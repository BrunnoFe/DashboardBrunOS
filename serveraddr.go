package main

// Endereço automático (0.40.0, decisão 75; termos em CONTEXT.md). O BrunOS deixa de confiar no IP que o
// Runtipi guardou (fica velho quando a rede, o roteador ou o IP mudam):
//
//   - as informações do Runtipi saem com o IP atual do servidor (para onde o server.lan aponta) e
//     avisam quando o IP do Runtipi não bate (aviso no sino);
//   - as checagens dos apps vão pelo caminho interno do Docker (Reach), que nunca muda;
//   - Integrações dos apps deste servidor, o SSH do desligamento seguro e a Conexão salva do próprio
//     servidor no Terminal podem ficar no automático. As que apontavam para o IP antigo são
//     convertidas uma vez, ao ligar.

import (
	"context"
	"log/slog"
	"net"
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

const keyIPStale = "runtipi-ip-stale"

// setupAddr liga o Endereço automático (chamado antes de qualquer leitura dos apps).
func (s *server) setupAddr() {
	s.addr = hostaddr.New()
	s.tipi.Decorate = func(info *runtipi.Info) {
		if !info.Found {
			return
		}
		s.addr.Seen(info.RuntipiIP, info.LocalDomain, info.Port)
		if cur := s.addr.Current(); cur != "" {
			info.InternalIP = cur
			info.IPStale = info.RuntipiIP != "" && cur != info.RuntipiIP
		}
		if r := s.addr.Reach(); r != "" {
			info.Reach = r
		}
		s.noteIPStale(*info)
	}
	integrations.AutoHost = func() string { return s.addr.Named() }
	integrations.ServerHosts = s.serverNames
	sshknown.AutoHosts = func() []string { return []string{s.addr.Reach(), s.addr.Named()} }
}

// noteIPStale avisa no sino uma vez quando o IP do Runtipi fica velho, e fecha o aviso quando volta a bater.
func (s *server) noteIPStale(info runtipi.Info) {
	if s.events == nil || s.addr.Current() == "" {
		return // sem o IP atual (DNS calado) não dá para dizer nada
	}
	if info.IPStale {
		s.events.Emit(events.Event{Kind: "runtipi-ip", Level: events.Aviso, Key: keyIPStale,
			Title: "O IP do servidor mudou",
			Body: "O servidor agora está em " + info.InternalIP + ", mas o Runtipi ainda guarda " + info.RuntipiIP +
				". O BrunOS já se ajustou sozinho; para os botões do próprio Runtipi, troque o IP em Runtipi → Configurações."})
		return
	}
	s.events.Resolve(keyIPStale, nil)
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
	if s.stats != nil {
		out = append(out, s.stats.Info().Hostname)
	}
	return out
}

// isSelf decide se host:porta salvo é este servidor: um dos nomes dele, ou um IP de casa que não responde
// mais enquanto a mesma porta responde aqui (o IP antigo depois de trocar de roteador).
func (s *server) isSelf(ctx context.Context, host string, port int) bool {
	h := strings.ToLower(strings.Trim(strings.TrimSpace(host), "[]"))
	if h == "" || port <= 0 {
		return false
	}
	for _, n := range s.serverNames() {
		if n != "" && strings.EqualFold(n, h) {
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
	s.tipi.Invalidate() // a próxima leitura já sai com o endereço descoberto
	s.migrateAuto(ctx)
	s.addr.Run(ctx)
}

// migrateAuto converte, uma vez só, o que apontava para este servidor por um endereço fixo.
func (s *server) migrateAuto(ctx context.Context) {
	self := func(host string, port int) bool { return s.isSelf(ctx, host, port) }
	adopt := func(from, to string) {
		if s.known == nil {
			return
		}
		if ok, err := s.known.Adopt(from, to); err != nil {
			slog.Warn("endereço automático: chave do servidor", "erro", err)
		} else if ok {
			slog.Info("endereço automático: chave do servidor levada para o automático", "de", from)
		}
	}
	if s.integ != nil {
		if n, err := s.integ.Store.MigrateAuto(self); err != nil {
			slog.Warn("endereço automático: integrações", "erro", err)
		} else if n > 0 {
			slog.Info("endereço automático: integrações convertidas", "quantas", n)
		}
	}
	if s.power != nil {
		if ok, err := s.power.MigrateAuto(self, adopt); err != nil {
			slog.Warn("endereço automático: desligamento seguro", "erro", err)
		} else if ok {
			slog.Info("endereço automático: desligamento seguro convertido")
		}
	}
	s.migrateTermConnections(self, adopt)
}

// migrateTermConnections liga o automático nas Conexões salvas do Terminal que apontam para este servidor
// (uma vez só: marca addrVersion nas preferências).
func (s *server) migrateTermConnections(self func(string, int) bool, adopt func(from, to string)) {
	s.settingMu.Lock()
	defer s.settingMu.Unlock()
	m, err := s.loadSettings()
	if err != nil || !welcomed(m) {
		return // primeira vez: nada salvo ainda (a interface grava o resto)
	}
	if v, _ := m["addrVersion"].(float64); v >= 1 {
		return
	}
	s.backupSettings(m, time.Now()) // cópia do dia antes de mexer
	n := 0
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
				c["auto"] = true
				adopt(sshknown.Addr(host, port), sshknown.Addr(sshknown.AutoName, port))
				n++
			}
		}
	}
	m["addrVersion"] = 1
	if err := store.WriteJSON(s.settingsPath(), m, 0o600); err != nil {
		slog.Warn("endereço automático: conexões do terminal", "erro", err)
		return
	}
	if n > 0 {
		slog.Info("endereço automático: conexões do terminal convertidas", "quantas", n)
	}
}
