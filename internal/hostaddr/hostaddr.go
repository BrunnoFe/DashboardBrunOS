// Package hostaddr é o Endereço automático (0.40.0, decisão 75; 0.40.1, decisão 76; termos em
// CONTEXT.md): como o BrunOS chega ao próprio servidor sem depender do IP que o Runtipi guardou, que fica
// velho quando a rede, o roteador ou o IP mudam.
//
//   - Caminho interno (Reach): de dentro do container, o servidor é sempre o "portão" da rede do Docker
//     (a rota padrão em /proc/net/route, ex.: 172.18.0.1). Esse endereço não muda com a rede de casa. As
//     checagens dos apps e o SSH do próprio servidor vão por ele. Se o portão não responder, vale o IP
//     atual; por último, o IP do Runtipi.
//   - IP atual (Current): o IP que o servidor tem agora na rede de casa, lido das placas de rede dele
//     (ifaces.go). A 0.40.0 perguntava ao DNS (para onde o server.lan aponta), mas de dentro do container
//     o DNS pode responder um IP velho: foi o defeito da 0.40.0. Agora o DNS só é usado se as placas não
//     puderem ser lidas (fora do container, testes), e serve para avisar quando ele ficou velho.
//
// Tudo é descoberto em segundo plano, a cada 2 minutos; quem pergunta recebe a resposta guardada na hora,
// sem esperar rede nem DNS. O último IP atual fica em StateFile, para a troca de IP ser notada mesmo
// quando ela acontece com o servidor desligado (troca de roteador).
package hostaddr

import (
	"bufio"
	"context"
	"encoding/hex"
	"log/slog"
	"net"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"brunos/internal/store"
)

// Every é o intervalo entre as descobertas.
const Every = 2 * time.Minute

// De onde veio o IP atual.
const (
	FromIface = "placa" // placas de rede do servidor (a fonte confiável)
	FromDNS   = "dns"   // plano B: o domínio local
)

// Resolver guarda as respostas do Endereço automático.
type Resolver struct {
	Override    string // BRUNOS_SERVER_ADDR: endereço fixo para chegar ao servidor (testes, instalação diferente)
	InContainer bool   // rodando dentro do Docker (existe /.dockerenv)
	RouteFile   string // padrão /proc/net/route (a rede do container: o portão do Docker)
	NetDir      string // /host/proc/1/net: a rede do servidor ("" = não dá para ler as placas)
	StateFile   string // /data/server-addr.json: último IP atual (para notar a troca depois de reiniciar)

	// Pin devolve a placa escolhida em Configurações ("" = automática).
	Pin func() string
	// OnChange avisa que o IP atual do servidor mudou (lido das placas): old não é mais deste servidor.
	OnChange func(ctx context.Context, old, cur string)
	// OnRefresh é chamado no fim de cada descoberta (avisos, informações dos apps).
	OnRefresh func()

	// trocáveis nos testes
	Dial   func(ctx context.Context, addr string) bool
	Lookup func(ctx context.Context, host string) ([]string, error)

	mu         sync.Mutex
	runtipiIP  string
	domain     string
	port       int // porta do Traefik (http), usada para conferir se o portão responde
	reach      string
	current    string
	source     string   // FromIface | FromDNS | ""
	dnsIP      string   // o que o domínio local respondeu ("" = não respondeu)
	ifaces     []Iface  // placas da rede de casa
	local      []string // todos os IPv4 do servidor
	pinMissing string   // placa escolhida que não está com IP
	last       string   // último IP atual gravado em StateFile
	loaded     bool
	kick       chan struct{}
}

// New monta o Resolver com os padrões do container.
func New() *Resolver {
	_, err := os.Stat("/.dockerenv")
	return &Resolver{
		Override:    strings.TrimSpace(os.Getenv("BRUNOS_SERVER_ADDR")),
		InContainer: err == nil,
		RouteFile:   "/proc/net/route",
		kick:        make(chan struct{}, 1),
	}
}

// Seen recebe o que o Runtipi guardou (IP, domínio local e porta do painel). Quando muda, a próxima
// descoberta acontece logo.
func (r *Resolver) Seen(runtipiIP, domain string, port int) {
	r.mu.Lock()
	changed := r.runtipiIP != runtipiIP || r.domain != domain || r.port != port
	r.runtipiIP, r.domain, r.port = runtipiIP, domain, port
	r.mu.Unlock()
	if changed {
		r.Kick()
	}
}

// Kick pede uma descoberta logo (ex.: a placa escolhida em Configurações mudou).
func (r *Resolver) Kick() {
	if r.kick == nil {
		return
	}
	select {
	case r.kick <- struct{}{}:
	default:
	}
}

// Run descobre de novo a cada Every (ou logo depois de Kick) até ctx acabar.
func (r *Resolver) Run(ctx context.Context) {
	if r.kick == nil {
		r.kick = make(chan struct{}, 1)
	}
	t := time.NewTicker(Every)
	defer t.Stop()
	for {
		r.Refresh(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-r.kick:
		}
	}
}

// Refresh faz uma descoberta agora (no máximo ~4 s: um DNS e uma conexão, com prazo).
func (r *Resolver) Refresh(ctx context.Context) {
	r.mu.Lock()
	runtipiIP, domain, port := r.runtipiIP, r.domain, r.port
	r.mu.Unlock()
	pin := ""
	if r.Pin != nil {
		pin = strings.TrimSpace(r.Pin())
	}

	ifaces, local := HostNet(r.NetDir)
	current, missing := pickIface(ifaces, pin)
	source := FromIface
	pinMissing := ""
	if missing {
		pinMissing = pin
	}

	dnsIP := ""
	if domain != "" && domain != "tipi.lan" {
		lctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		addrs, err := r.lookup(lctx, domain)
		cancel()
		if err == nil {
			dnsIP = pickLAN(addrs)
		}
	}
	if current == "" { // sem as placas (fora do container, /proc do servidor não montado): plano B
		current, source = dnsIP, FromDNS
	}
	if current == "" {
		source = ""
	}

	reach := r.Override
	if reach == "" && r.InContainer {
		if gw := Gateway(r.RouteFile); gw != "" {
			if port <= 0 {
				port = 80
			}
			dctx, cancel := context.WithTimeout(ctx, 2*time.Second)
			if r.dial(dctx, net.JoinHostPort(gw, strconv.Itoa(port))) {
				reach = gw
			}
			cancel()
		}
	}
	if reach == "" {
		reach = current
	}
	if reach == "" {
		reach = runtipiIP
	}

	r.mu.Lock()
	r.reach, r.current, r.source, r.dnsIP = reach, current, source, dnsIP
	r.ifaces, r.local, r.pinMissing = ifaces, local, pinMissing
	r.mu.Unlock()

	if source == FromIface {
		if old, ok := r.noteChange(current, local); ok && r.OnChange != nil {
			r.OnChange(ctx, old, current)
		}
	}
	if r.OnRefresh != nil {
		r.OnRefresh()
	}
}

type addrState struct {
	IP string `json:"ip"`
	At int64  `json:"at"`
}

// noteChange grava o IP atual e diz se ele mudou de verdade: o anterior não é mais deste servidor (se
// continua sendo, foi só a escolha da placa que mudou). Na primeira vez, sem arquivo, o IP do Runtipi
// conta como o anterior quando não é mais deste servidor (atualização vinda de uma versão antiga).
func (r *Resolver) noteChange(cur string, local []string) (old string, changed bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.loaded {
		r.loaded = true
		var st addrState
		if r.StateFile != "" {
			if _, err := store.ReadJSON(r.StateFile, &st); err != nil {
				slog.Warn("endereço automático: último IP ilegível", "erro", err)
			}
		}
		r.last = st.IP
	}
	if r.last == cur {
		return "", false
	}
	old = r.last
	if old == "" && r.runtipiIP != "" && r.runtipiIP != cur {
		old = r.runtipiIP
	}
	r.last = cur
	if r.StateFile != "" {
		if err := store.WriteJSON(r.StateFile, addrState{IP: cur, At: time.Now().Unix()}, 0o600); err != nil {
			slog.Warn("endereço automático: gravar o último IP", "erro", err)
		}
	}
	if old == "" || slices.Contains(local, old) {
		return "", false
	}
	return old, true
}

// Reach é o endereço para o BrunOS chegar ao servidor por dentro ("" = ainda não sabe).
func (r *Resolver) Reach() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.reach != "" {
		return r.reach
	}
	if r.Override != "" {
		return r.Override
	}
	if r.current != "" {
		return r.current
	}
	return r.runtipiIP
}

// Named é o endereço para pedidos em que o app confere o nome usado (Nextcloud e seus "domínios
// confiáveis", cabeçalhos da Janela de app): o IP atual, como o navegador usaria; sem ele, Reach.
func (r *Resolver) Named() string {
	if c := r.Current(); c != "" && r.Override == "" {
		return c
	}
	return r.Reach()
}

// Current é o IP atual do servidor na rede de casa ("" = ainda não sabe).
func (r *Resolver) Current() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.current
}

// Source diz de onde veio o IP atual (FromIface, FromDNS ou "").
func (r *Resolver) Source() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.source
}

// DNS é o IP que o domínio local respondeu na última descoberta ("" = não respondeu).
func (r *Resolver) DNS() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.dnsIP
}

// Domain é o domínio local do Runtipi (ex.: server.lan).
func (r *Resolver) Domain() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.domain
}

// Ifaces são as placas da rede de casa (a que leva ao roteador primeiro).
func (r *Resolver) Ifaces() []Iface {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.ifaces)
}

// Local são todos os IPv4 do servidor (vazio = as placas não puderam ser lidas).
func (r *Resolver) Local() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.local)
}

// PinMissing é a placa escolhida em Configurações que não está com IP ("" = tudo certo).
func (r *Resolver) PinMissing() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.pinMissing
}

// IsServerIP diz se ip é do servidor. Sem as placas, compara com o IP atual.
func (r *Resolver) IsServerIP(ip string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.local) > 0 {
		return slices.Contains(r.local, ip)
	}
	return ip != "" && ip == r.current
}

func (r *Resolver) dial(ctx context.Context, addr string) bool {
	if r.Dial != nil {
		return r.Dial(ctx, addr)
	}
	c, err := (&net.Dialer{}).DialContext(ctx, "tcp", addr)
	if err != nil {
		return false
	}
	c.Close()
	return true
}

func (r *Resolver) lookup(ctx context.Context, host string) ([]string, error) {
	if r.Lookup != nil {
		return r.Lookup(ctx, host)
	}
	return net.DefaultResolver.LookupHost(ctx, host)
}

// pickLAN escolhe o primeiro IPv4 de rede de casa (192.168.x, 10.x, 172.16-31.x) da lista.
func pickLAN(addrs []string) string {
	for _, a := range addrs {
		ip := net.ParseIP(a)
		if ip != nil && ip.To4() != nil && ip.IsPrivate() {
			return ip.String()
		}
	}
	return ""
}

// Gateway lê a rota padrão de /proc/net/route ("" se não houver). O arquivo tem o endereço em
// hexadecimal com os bytes ao contrário (little-endian): 0101A8C0 = 192.168.1.1.
func Gateway(routeFile string) string {
	f, err := os.Open(routeFile)
	if err != nil {
		return ""
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fs := strings.Fields(sc.Text())
		if len(fs) < 3 || fs[1] != "00000000" {
			continue // só a rota padrão (destino 0.0.0.0)
		}
		b, err := hex.DecodeString(fs[2])
		if err != nil || len(b) != 4 {
			continue
		}
		ip := net.IPv4(b[3], b[2], b[1], b[0])
		if ip.IsUnspecified() {
			continue
		}
		return ip.String()
	}
	return ""
}
