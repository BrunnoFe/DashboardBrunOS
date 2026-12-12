package main

// Endereço automático (0.40.0, decisão 75; 0.40.1, decisão 76; termos em CONTEXT.md). O BrunOS não confia
// no IP que o Runtipi guardou nem no que o DNS responde (os dois ficam velhos quando a rede, o roteador
// ou o IP mudam): o IP atual sai das placas de rede do servidor.
//
//   - as informações do Runtipi saem com o IP atual e avisam quando o IP do Runtipi não é mais do
//     servidor (aviso no sino);
//   - as checagens dos apps vão pelo caminho interno do Docker (Reach), que nunca muda;
//   - Integrações dos apps deste servidor, o SSH do desligamento seguro e a Conexão salva do próprio
//     servidor no Terminal podem ficar no automático. As que apontavam para o IP antigo são convertidas
//     uma vez ao ligar (0.40.0) e de novo a cada troca de IP (0.40.1);
//   - avisos no sino: troca de IP (informação), IP do Runtipi velho, domínio local velho no DNS, placa
//     escolhida sem IP e IP antigo em "Servidor na forma Porta".

import (
	"context"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"brunos/internal/events"
	"brunos/internal/hostaddr"
	"brunos/internal/integrations"
	"brunos/internal/runtipi"
	"brunos/internal/sshknown"
	"brunos/internal/store"
)

const (
	keyIPStale     = "runtipi-ip-stale"
	keyDNSStale    = "server-dns-stale"
	keyIfaceGone   = "server-iface-missing"
	keyServerHost  = "server-host-stale"
	settingIface   = "serverIface" // placa escolhida em Configurações ("" = automática)
	settingSrvHost = "serverHost"  // "Servidor na forma Porta"
)

// setupAddr liga o Endereço automático (chamado antes de qualquer leitura dos apps).
func (s *server) setupAddr() {
	s.addr = hostaddr.New()
	if s.cfg.HostProc != "" {
		dir := filepath.Join(s.cfg.HostProc, "1", "net")
		if _, err := os.Stat(filepath.Join(dir, "fib_trie")); err == nil {
			s.addr.NetDir = dir
		}
	}
	if s.cfg.DataDir != "" {
		s.addr.StateFile = filepath.Join(s.cfg.DataDir, "server-addr.json")
	}
	s.addr.Pin = func() string { v, _ := s.readSettings()[settingIface].(string); return v }
	s.addr.OnChange = s.addrChanged
	s.addr.OnRefresh = s.noteAddr
	s.tipi.Decorate = func(info *runtipi.Info) {
		if !info.Found {
			return
		}
		s.addr.Seen(info.RuntipiIP, info.LocalDomain, info.Port)
		if cur := s.addr.Current(); cur != "" {
			info.InternalIP = cur
			info.IPStale = info.RuntipiIP != "" && !s.addr.IsServerIP(info.RuntipiIP)
		}
		if r := s.addr.Reach(); r != "" {
			info.Reach = r
		}
		info.ServerIPs = s.addr.Local()
		for _, f := range s.addr.Ifaces() {
			info.Ifaces = append(info.Ifaces, runtipi.NetIface{Name: f.Name, IP: f.IP, Default: f.Default})
		}
		info.IfaceMissing = s.addr.PinMissing()
		s.noteIPStale(*info)
	}
	integrations.AutoHost = func() string { return s.addr.Named() }
	integrations.ServerHosts = s.serverNames
	sshknown.AutoHosts = func() []string { return []string{s.addr.Reach(), s.addr.Named()} }
}

// noteIPStale avisa no sino uma vez quando o IP do Runtipi fica velho, e fecha o aviso quando volta a bater.
func (s *server) noteIPStale(info runtipi.Info) {
	if s.events == nil || s.addr.Current() == "" {
		return // sem o IP atual não dá para dizer nada
	}
	if info.IPStale {
		s.events.Emit(events.Event{Kind: "runtipi-ip", Level: events.Aviso, Key: keyIPStale,
			Title: "O Runtipi guarda o IP antigo",
			Body: "O servidor agora está em " + info.InternalIP + ", mas o Runtipi ainda guarda " + info.RuntipiIP +
				". O BrunOS já se ajustou sozinho; para os botões do próprio Runtipi, troque o IP em Runtipi → Configurações."})
		return
	}
	s.events.Resolve(keyIPStale, nil)
}

// noteAddr roda no fim de cada descoberta: as informações dos apps saem de novo e os avisos que dependem
// do IP atual abrem ou fecham.
func (s *server) noteAddr() {
	s.tipi.Invalidate()
	if s.events == nil {
		return
	}
	cur := s.addr.Current()
	fromIface := s.addr.Source() == hostaddr.FromIface

	// domínio local velho no DNS (só dá para dizer quando o IP atual veio das placas)
	if dns, dom := s.addr.DNS(), s.addr.Domain(); fromIface && dns != "" {
		if !s.addr.IsServerIP(dns) {
			s.events.Emit(events.Event{Kind: "server-dns", Level: events.Aviso, Key: keyDNSStale,
				Title: "O " + dom + " aponta para o IP antigo",
				Body: "O DNS que o servidor usa responde " + dom + " → " + dns + ", mas o servidor está em " + cur +
					". O BrunOS não depende disso, mas outros apps e aparelhos que usam esse DNS podem abrir o endereço errado.",
				Meta: map[string]any{"domain": dom, "dns": dns, "ip": cur}})
		} else {
			s.events.Resolve(keyDNSStale, nil)
		}
	}

	// placa escolhida em Configurações sem IP
	if gone := s.addr.PinMissing(); gone != "" {
		body := "A placa " + gone + " escolhida em Configurações não está com IP"
		if cur != "" {
			body += "; o BrunOS está usando " + cur + " até ela voltar."
		} else {
			body += "."
		}
		s.events.Emit(events.Event{Kind: "server-iface", Level: events.Aviso, Key: keyIfaceGone,
			Title: "A placa de rede escolhida está sem IP", Body: body, Meta: map[string]any{"iface": gone}})
	} else {
		s.events.Resolve(keyIfaceGone, nil)
	}

	// IP antigo em "Servidor na forma Porta"
	h, _ := s.readSettings()[settingSrvHost].(string)
	if old := staleServerHost(h, fromIface, s.addr.IsServerIP); old != "" {
		s.events.Emit(events.Event{Kind: "server-host-stale", Level: events.Aviso, Key: keyServerHost,
			Title: "IP antigo em Configurações",
			Body: "Em Configurações → Apps → Servidor na forma Porta está escrito " + old + ", que não é mais o IP do servidor" +
				iff(cur != "", " (agora "+cur+")", "") + ". Deixe o campo vazio para o BrunOS seguir o servidor sozinho.",
			Meta: map[string]any{"host": old}})
	} else {
		s.events.Resolve(keyServerHost, nil)
	}
}

// staleServerHost devolve o IP escrito em "Servidor na forma Porta" quando ele é um IP de casa que não é
// mais do servidor ("" = tudo certo, vazio, nome como server.lan, ou sem as placas para conferir).
func staleServerHost(h string, fromIface bool, isServer func(string) bool) string {
	h = strings.TrimSpace(h)
	if host, _, err := net.SplitHostPort(h); err == nil {
		h = host
	}
	ip := net.ParseIP(strings.Trim(h, "[]"))
	if !fromIface || ip == nil || ip.To4() == nil || !ip.IsPrivate() || isServer(ip.String()) {
		return ""
	}
	return ip.String()
}

func iff(c bool, a, b string) string {
	if c {
		return a
	}
	return b
}

// addrChanged: o IP do servidor mudou (lido das placas). Avisa uma vez e converte o que estava salvo com
// o IP antigo (integrações, desligamento seguro, Conexões do Terminal) para o automático.
func (s *server) addrChanged(ctx context.Context, old, cur string) {
	slog.Info("endereço automático: o servidor mudou de IP", "de", old, "para", cur)
	if s.events != nil {
		s.events.Emit(events.Event{Kind: "server-ip", Level: events.Info,
			Title: "O servidor mudou de IP",
			Body: "Era " + old + " e agora é " + cur + ". O BrunOS já se ajustou sozinho: apps, integrações, terminal e " +
				"desligamento seguro continuam funcionando.",
			Meta: map[string]any{"old": old, "ip": cur}})
	}
	isOld := func(host string, _ int) bool {
		return strings.EqualFold(strings.Trim(strings.TrimSpace(host), "[]"), old)
	}
	s.convertAuto(isOld)
}

// namedHost é o endereço para pedidos em que o app confere o nome usado (IP atual; sem ele, o de dentro).
func (s *server) namedHost(info runtipi.Info) string {
	if s.addr != nil {
		if h := s.addr.Named(); h != "" {
			return h
		}
	}
	return info.Reach
}

// serverNames são os nomes que já significam "este servidor".
func (s *server) serverNames() []string {
	_, info := s.tipi.Apps()
	out := []string{info.RuntipiIP, info.InternalIP, info.LocalDomain, s.addr.Reach(), s.addr.Current()}
	out = append(out, s.addr.Local()...)
	if s.stats != nil {
		out = append(out, s.stats.Info().Hostname)
	}
	return slices.DeleteFunc(out, func(n string) bool { return n == "" })
}

// isSelf decide se host:porta salvo é este servidor: um dos nomes dele, ou um IP de casa que não responde
// mais enquanto a mesma porta responde aqui (o IP antigo depois de trocar de roteador).
func (s *server) isSelf(ctx context.Context, host string, port int) bool {
	h := strings.ToLower(strings.Trim(strings.TrimSpace(host), "[]"))
	if h == "" || port <= 0 {
		return false
	}
	for _, n := range s.serverNames() {
		if strings.EqualFold(n, h) {
			return true
		}
	}
	ip := net.ParseIP(h)
	if ip == nil || ip.To4() == nil || !ip.IsPrivate() {
		return false
	}
	if tcpOpen(ctx, net.JoinHostPort(h, strconv.Itoa(port))) {
		return false // o endereço salvo ainda responde: pode ser outro computador
	}
	for _, here := range []string{s.addr.Reach(), s.addr.Named()} {
		if here != "" && tcpOpen(ctx, net.JoinHostPort(here, strconv.Itoa(port))) {
			return true
		}
	}
	return false
}

func tcpOpen(ctx context.Context, addr string) bool {
	c, err := (&net.Dialer{Timeout: 1500 * time.Millisecond}).DialContext(ctx, "tcp", addr)
	if err != nil {
		return false
	}
	c.Close()
	return true
}

// runAddr descobre o endereço em segundo plano e, na primeira volta, faz as conversões únicas.
func (s *server) runAddr(ctx context.Context) {
	_, _ = s.tipi.Apps() // passa o IP e o domínio do Runtipi para o Resolver
	s.addr.Refresh(ctx)
	s.migrateAuto(ctx)
	s.addr.Run(ctx)
}

// migrateAuto converte, uma vez só (0.40.0), o que apontava para este servidor por um endereço fixo.
func (s *server) migrateAuto(ctx context.Context) {
	self := func(host string, port int) bool { return s.isSelf(ctx, host, port) }
	if s.integ != nil {
		if n, err := s.integ.Store.MigrateAuto(self); err != nil {
			slog.Warn("endereço automático: integrações", "erro", err)
		} else if n > 0 {
			slog.Info("endereço automático: integrações convertidas", "quantas", n)
		}
	}
	if s.power != nil {
		if ok, err := s.power.MigrateAuto(self, s.adoptKey); err != nil {
			slog.Warn("endereço automático: desligamento seguro", "erro", err)
		} else if ok {
			slog.Info("endereço automático: desligamento seguro convertido")
		}
	}
	s.migrateTermConnections(self, true)
}

// convertAuto liga o automático em tudo que self reconhece como este servidor (a cada troca de IP).
func (s *server) convertAuto(self func(string, int) bool) {
	if s.integ != nil {
		if n, err := s.integ.Store.AutoFor(self); err != nil {
			slog.Warn("endereço automático: integrações", "erro", err)
		} else if n > 0 {
			slog.Info("endereço automático: integrações convertidas", "quantas", n)
		}
	}
	if s.power != nil {
		if ok, err := s.power.AutoFor(self, s.adoptKey); err != nil {
			slog.Warn("endereço automático: desligamento seguro", "erro", err)
		} else if ok {
			slog.Info("endereço automático: desligamento seguro convertido")
		}
	}
	s.migrateTermConnections(self, false)
}

// adoptKey leva a chave SSH confirmada do endereço antigo para o nome automático (não muda com o IP).
func (s *server) adoptKey(from, to string) {
	if s.known == nil {
		return
	}
	if ok, err := s.known.Adopt(from, to); err != nil {
		slog.Warn("endereço automático: chave do servidor", "erro", err)
	} else if ok {
		slog.Info("endereço automático: chave do servidor levada para o automático", "de", from)
	}
}

// migrateTermConnections liga o automático nas Conexões salvas do Terminal que apontam para este servidor.
// once = a conversão única da 0.40.0 (marca addrVersion nas preferências); sem once, roda a cada troca de IP.
func (s *server) migrateTermConnections(self func(string, int) bool, once bool) {
	s.settingMu.Lock()
	defer s.settingMu.Unlock()
	m, err := s.loadSettings()
	if err != nil || !welcomed(m) {
		return // primeira vez: nada salvo ainda (a interface grava o resto)
	}
	if v, _ := m["addrVersion"].(float64); once && v >= 1 {
		return
	}
	var conv []map[string]any
	if list, ok := m["termConnections"].([]any); ok {
		for _, x := range list {
			c, ok := x.(map[string]any)
			if !ok {
				continue
			}
			if auto, _ := c["auto"].(bool); auto {
				continue
			}
			host, _ := c["host"].(string)
			port := 22
			if p, ok := c["port"].(float64); ok && p > 0 {
				port = int(p)
			}
			if self(host, port) {
				conv = append(conv, c)
			}
		}
	}
	if len(conv) == 0 && !once {
		return // nada a mudar: não grava
	}
	s.backupSettings(m, time.Now()) // cópia do dia antes de mexer
	for _, c := range conv {
		host, _ := c["host"].(string)
		port := 22
		if p, ok := c["port"].(float64); ok && p > 0 {
			port = int(p)
		}
		c["auto"] = true
		s.adoptKey(sshknown.Addr(host, port), sshknown.Addr(sshknown.AutoName, port))
	}
	if once {
		m["addrVersion"] = 1
	}
	if err := store.WriteJSON(s.settingsPath(), m, 0o600); err != nil {
		slog.Warn("endereço automático: conexões do terminal", "erro", err)
		return
	}
	if n := len(conv); n > 0 {
		slog.Info("endereço automático: conexões do terminal convertidas", "quantas", n)
	}
}
