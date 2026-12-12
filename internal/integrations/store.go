package integrations

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log/slog"
	"net"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"

	"brunos/internal/secret"
	"brunos/internal/store"
)

// Limites de frequência (decisão do Bruno: 10 s a 1 h).
const (
	MinInterval = 10
	MaxInterval = 3600
	maxItems    = 50
)

// AlertSetting é a escolha do Bruno para um Aviso pronto.
type AlertSetting struct {
	On    bool    `json:"on"`
	Value float64 `json:"value,omitempty"`
}

// Integration como fica no disco (Secret cifrado).
type Integration struct {
	ID       string                  `json:"id"`
	Kind     string                  `json:"kind"`
	Name     string                  `json:"name"`
	URL      string                  `json:"url"`
	User     string                  `json:"user,omitempty"`
	Secret   string                  `json:"secret,omitempty"`
	Secret2  string                  `json:"secret2,omitempty"` // segunda credencial cifrada (0.37.0: senha de app dos arquivos do Nextcloud)
	Interval int                     `json:"interval"`
	Alerts   map[string]AlertSetting `json:"alerts,omitempty"`
	Options  map[string]string       `json:"options,omitempty"` // campos extras (não secretos)
	// Auto: Endereço automático (0.40.0, decisão 75). O app está neste servidor: o nome guardado em URL é
	// só o da última vez; cada busca troca pelo caminho interno até o servidor (AutoHost).
	Auto bool `json:"auto,omitempty"`
}

// AutoHost devolve por onde chegar ao próprio servidor (definido em main, pelo Endereço automático).
var AutoHost = func() string { return "" }

// ServerHosts são os nomes que já significam "este servidor" (IP atual, IP do Runtipi, domínio local):
// trocar um deles pelo automático não é mudar de servidor, então a senha/token guardado continua valendo.
var ServerHosts = func() []string { return nil }

// EffectiveURL é o endereço que as buscas usam: no automático, o nome é trocado pelo caminho interno.
func (i Integration) EffectiveURL() string {
	if !i.Auto || i.URL == "" {
		return i.URL
	}
	h := AutoHost()
	if h == "" {
		return i.URL
	}
	u, err := url.Parse(i.URL)
	if err != nil || u.Host == "" {
		return i.URL
	}
	if p := u.Port(); p != "" {
		u.Host = net.JoinHostPort(h, p)
	} else {
		u.Host = h
	}
	return u.String()
}

// Public é o que vai para o navegador: nunca o segredo.
type Public struct {
	ID         string                  `json:"id"`
	Kind       string                  `json:"kind"`
	Name       string                  `json:"name"`
	URL        string                  `json:"url"`
	User       string                  `json:"user,omitempty"`
	HasSecret  bool                    `json:"hasSecret"`
	HasSecret2 bool                    `json:"hasSecret2,omitempty"`
	Interval   int                     `json:"interval"`
	Alerts     map[string]AlertSetting `json:"alerts"`
	Options    map[string]string       `json:"options"`
	Auto       bool                    `json:"auto,omitempty"`
}

func (i Integration) Public() Public {
	a := i.Alerts
	if a == nil {
		a = map[string]AlertSetting{}
	}
	o := i.Options
	if o == nil {
		o = map[string]string{}
	}
	return Public{ID: i.ID, Kind: i.Kind, Name: i.Name, URL: i.URL, User: i.User, HasSecret: i.Secret != "", HasSecret2: i.Secret2 != "", Interval: i.Interval, Alerts: a, Options: o, Auto: i.Auto}
}

// Input é o que chega da interface ao criar/editar. Secret nil = manter o atual; "" = apagar.
type Input struct {
	Kind     string                  `json:"kind"`
	Name     string                  `json:"name"`
	URL      string                  `json:"url"`
	User     string                  `json:"user"`
	Secret   *string                 `json:"secret"`
	Secret2  *string                 `json:"secret2"` // nil = manter; "" = apagar (0.37.0)
	Interval int                     `json:"interval"`
	Alerts   map[string]AlertSetting `json:"alerts"`
	Options  map[string]string       `json:"options"`
	Auto     bool                    `json:"auto"` // Endereço automático (0.40.0)
}

// ErrInput é um erro de validação com mensagem em pt-BR.
type ErrInput struct{ Msg string }

func (e *ErrInput) Error() string { return e.Msg }

var ErrNotFound = errors.New("integração não encontrada")

type file struct {
	Version      int           `json:"version"`
	Integrations []Integration `json:"integrations"`
}

// Store guarda as integrações em /data/integrations.json (0600, escrita atômica).
type Store struct {
	path    string
	box     *secret.Box
	mu      sync.Mutex
	list    []Integration
	version int
}

// fileVersion 2 (0.40.0): a conversão para o Endereço automático já rodou.
const fileVersion = 2

func NewStore(path string, box *secret.Box) *Store {
	s := &Store{path: path, box: box}
	var f file
	if _, err := store.ReadJSON(path, &f); err != nil {
		slog.Warn("integrações: arquivo ilegível, começando do zero", "erro", err)
	}
	s.list, s.version = f.Integrations, f.Version
	return s
}

func (s *Store) saveLocked() error {
	if s.path == "" {
		return nil
	}
	v := s.version
	if v < 1 {
		v = 1
	}
	return store.WriteJSON(s.path, file{Version: v, Integrations: s.list}, 0o600)
}

// SetTuyaHost troca o IP (e a versão do protocolo) de uma Tomada Tuya reencontrada na rede. A chave local
// continua: quem respondeu no endereço novo provou ter a mesma chave (tuyarelocate.go).
func (s *Store) SetTuyaHost(id, host, version string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, it := range s.list {
		if it.ID != id || it.Kind != "tuya" {
			continue
		}
		o := map[string]string{}
		for k, v := range it.Options {
			o[k] = v
		}
		o["host"] = host
		if version != "" {
			o["version"] = version
		}
		s.list[i].Options = o
		return s.saveLocked()
	}
	return ErrNotFound
}

// MigrateAuto liga, uma vez só, o Endereço automático nas integrações que apontam para este servidor
// (self decide pelo nome e pela porta; ex.: o IP antigo com a porta de um app do Runtipi). Devolve
// quantas mudaram. A senha/token continua: é o mesmo servidor.
func (s *Store) MigrateAuto(self func(host string, port int) bool) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.version >= fileVersion {
		return 0, nil
	}
	n := s.autoLocked(self)
	s.version = fileVersion
	return n, s.saveLocked()
}

// AutoFor liga o Endereço automático nas integrações que self reconhece como este servidor, a qualquer
// momento (0.40.1: a cada troca de IP, com self = "é o IP antigo"). Só grava se algo mudou.
func (s *Store) AutoFor(self func(host string, port int) bool) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := s.autoLocked(self)
	if n == 0 {
		return 0, nil
	}
	return n, s.saveLocked()
}

func (s *Store) autoLocked(self func(host string, port int) bool) int {
	n := 0
	for i, it := range s.list {
		if it.Auto || it.URL == "" {
			continue
		}
		u, err := url.Parse(it.URL)
		if err != nil || u.Hostname() == "" {
			continue
		}
		port, _ := strconv.Atoi(u.Port())
		if port == 0 {
			port = map[string]int{"http": 80, "https": 443}[strings.ToLower(u.Scheme)]
		}
		if self(u.Hostname(), port) {
			s.list[i].Auto = true
			n++
		}
	}
	return n
}

// List devolve uma cópia, por nome.
func (s *Store) List() []Integration {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := append([]Integration(nil), s.list...)
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out
}

func (s *Store) Get(id string) (Integration, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, it := range s.list {
		if it.ID == id {
			return it, true
		}
	}
	return Integration{}, false
}

// Config decifra a credencial para uma busca.
func (s *Store) Config(it Integration) (Config, error) {
	sec, err := s.box.Open(it.Secret)
	if err != nil {
		return Config{}, ferr("não foi possível ler a senha/token guardado (cadastre de novo)")
	}
	return Config{URL: it.EffectiveURL(), User: it.User, Secret: sec, Options: it.Options}, nil
}

// credOrigin é o "lugar" a que a senha/token pertence: esquema://host:porta, com o próprio servidor
// (automático ou por um dos nomes dele) contando como um lugar só.
func credOrigin(it Integration) string {
	o := originOf(it.URL)
	u, err := url.Parse(it.URL)
	if err != nil || u.Host == "" {
		return o
	}
	host := strings.ToLower(u.Hostname())
	self := it.Auto
	for _, h := range ServerHosts() {
		self = self || (h != "" && strings.EqualFold(h, host))
	}
	if !self {
		return o
	}
	port := u.Port()
	if port == "" {
		port = map[string]string{"http": "80", "https": "443"}[strings.ToLower(u.Scheme)]
	}
	return strings.ToLower(u.Scheme) + "://servidor:" + port
}

// originOf devolve esquema://host:porta (porta padrão preenchida, tudo minúsculo) de um endereço.
func originOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return strings.ToLower(raw)
	}
	port := u.Port()
	if port == "" {
		port = map[string]string{"http": "80", "https": "443"}[strings.ToLower(u.Scheme)]
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Hostname()) + ":" + port
}

// Validate confere a entrada e devolve a integração pronta (sem id e com o segredo anterior).
func (s *Store) Validate(in Input, prev *Integration) (Integration, error) {
	k := KindByID(in.Kind)
	if k == nil {
		return Integration{}, &ErrInput{"tipo de integração desconhecido"}
	}
	info := k.Info()
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		in.Name = info.Name
	}
	if len([]rune(in.Name)) > 60 {
		return Integration{}, &ErrInput{"nome muito longo (máx. 60)"}
	}
	in.URL = strings.TrimRight(strings.TrimSpace(in.URL), "/")
	if info.NoURL {
		in.URL = ""
	} else if u, err := url.Parse(in.URL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return Integration{}, &ErrInput{"endereço inválido: use http:// ou https:// seguido do IP ou nome e da porta"}
	} else if u.RawQuery != "" || u.Fragment != "" || strings.ContainsAny(in.URL, "?#") {
		// "?" e "#" deixariam escolher o caminho final do pedido (o caminho de cada Tipo seria ignorado)
		return Integration{}, &ErrInput{"endereço inválido: tire o que vem depois de ? ou #"}
	}
	if len(in.User) > 200 {
		return Integration{}, &ErrInput{"usuário muito longo"}
	}
	if in.Interval == 0 {
		in.Interval = info.Interval
	}
	if in.Interval < MinInterval || in.Interval > MaxInterval {
		return Integration{}, &ErrInput{"a frequência deve ficar entre 10 segundos e 1 hora"}
	}
	it := Integration{Kind: in.Kind, Name: in.Name, URL: in.URL, User: strings.TrimSpace(in.User), Interval: in.Interval, Alerts: map[string]AlertSetting{}, Auto: in.Auto && in.URL != ""}
	if prev != nil {
		it.ID, it.Secret, it.Secret2 = prev.ID, prev.Secret, prev.Secret2
	}
	seal := func(v *string, dst *string) error {
		if v == nil {
			return nil
		}
		if len(*v) > 4096 {
			return &ErrInput{"senha/token muito longo"}
		}
		if *v == "" {
			*dst = ""
			return nil
		}
		sealed, err := s.box.Seal(*v)
		if err != nil {
			return err
		}
		*dst = sealed
		return nil
	}
	if in.Secret != nil {
		if len(*in.Secret) > 4096 {
			return Integration{}, &ErrInput{"senha/token muito longo"}
		}
		sealed, err := s.box.Seal(*in.Secret)
		if err != nil {
			return Integration{}, err
		}
		it.Secret = sealed
	}
	has2 := false
	for _, f := range info.Fields {
		has2 = has2 || f.ID == "secret2"
	}
	if has2 { // só Tipos que declaram a segunda credencial a guardam
		if err := seal(in.Secret2, &it.Secret2); err != nil {
			return Integration{}, err
		}
	} else {
		it.Secret2 = ""
	}
	for _, f := range info.Fields {
		if f.Required && f.ID == "secret" && it.Secret == "" {
			return Integration{}, &ErrInput{f.Label + " é obrigatório"}
		}
		if f.ID == "url" || f.ID == "user" || f.ID == "secret" || f.ID == "secret2" {
			continue
		}
		// campo extra (ex.: álbum): só os que o Tipo declara, texto curto
		v := strings.TrimSpace(in.Options[f.ID])
		if len(v) > 200 {
			return Integration{}, &ErrInput{f.Label + " muito longo"}
		}
		if v != "" {
			if it.Options == nil {
				it.Options = map[string]string{}
			}
			it.Options[f.ID] = v
		}
	}
	// a senha/token guardado vale só para o endereço onde foi digitado: trocar o endereço (ou o IP da
	// tomada) sem digitar de novo mandaria a credencial para outro servidor
	moved := prev != nil && (credOrigin(*prev) != credOrigin(it) || prev.Options["host"] != it.Options["host"])
	if moved && in.Secret == nil && prev.Secret != "" {
		return Integration{}, &ErrInput{"o endereço mudou: digite a senha/token de novo"}
	}
	if moved && in.Secret2 == nil && prev.Secret2 != "" { // a senha de app também vale só para o endereço dela
		return Integration{}, &ErrInput{"o endereço mudou: digite a senha de app dos arquivos de novo"}
	}
	known := map[string]AlertDef{}
	for _, a := range info.Alerts {
		known[a.ID] = a
	}
	for id, a := range in.Alerts {
		def, ok := known[id]
		if !ok {
			continue
		}
		if def.Fixed {
			a.Value = 0
		}
		it.Alerts[id] = a
	}
	return it, nil
}

func newID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// Add cria uma integração nova.
func (s *Store) Add(in Input) (Integration, error) {
	it, err := s.Validate(in, nil)
	if err != nil {
		return it, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.list) >= maxItems {
		return it, &ErrInput{"limite de 50 integrações"}
	}
	it.ID = newID()
	s.list = append(s.list, it)
	return it, s.saveLocked()
}

// Update altera uma integração (o tipo não muda).
func (s *Store) Update(id string, in Input) (Integration, error) {
	prev, ok := s.Get(id)
	if !ok {
		return Integration{}, ErrNotFound
	}
	in.Kind = prev.Kind
	it, err := s.Validate(in, &prev)
	if err != nil {
		return it, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.list {
		if s.list[i].ID == id {
			s.list[i] = it
			return it, s.saveLocked()
		}
	}
	return Integration{}, ErrNotFound
}

func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.list {
		if s.list[i].ID == id {
			s.list = append(s.list[:i], s.list[i+1:]...)
			return s.saveLocked()
		}
	}
	return ErrNotFound
}
