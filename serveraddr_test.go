package main

import (
	"context"
	"testing"

	"brunos/internal/events"
	"brunos/internal/hostaddr"
)

func TestStaleServerHost(t *testing.T) {
	isServer := func(ip string) bool { return ip == "192.168.0.16" }
	for _, c := range []struct {
		in, want  string
		fromIface bool
	}{
		{"192.168.1.56", "192.168.1.56", true}, // o caso real: IP antigo escrito à mão
		{"192.168.1.56:8080", "192.168.1.56", true},
		{"192.168.0.16", "", true}, // ainda é do servidor
		{"server.lan", "", true},   // nome não fica velho
		{"", "", true},
		{"8.8.8.8", "", true},       // não é IP de casa: não dá palpite
		{"192.168.1.56", "", false}, // sem as placas para conferir: não avisa
		{" 192.168.1.56 ", "192.168.1.56", true},
	} {
		if got := staleServerHost(c.in, c.fromIface, isServer); got != c.want {
			t.Errorf("staleServerHost(%q, %v) = %q, quero %q", c.in, c.fromIface, got, c.want)
		}
	}
}

// A cada troca de IP: aviso de informação e as Conexões do Terminal com o IP antigo viram automáticas
// (as de outros aparelhos ficam como estão).
func TestAddrChangedConverteConexoes(t *testing.T) {
	s := settingsServer(t)
	s.events = events.New("")
	s.addr = &hostaddr.Resolver{}
	body := `{"welcomed":true,"addrVersion":1,"termConnections":[` +
		`{"name":"servidor","host":"192.168.1.56","port":22},` +
		`{"name":"raspberry","host":"192.168.1.30","port":22},` +
		`{"name":"já automático","host":"x","port":22,"auto":true}]}`
	if w := put(t, s, body); w.Code != 200 {
		t.Fatalf("salvar: %d", w.Code)
	}
	s.addrChanged(context.Background(), "192.168.1.56", "192.168.0.16")

	list, _ := s.readSettings()["termConnections"].([]any)
	auto := map[string]bool{}
	for _, x := range list {
		c := x.(map[string]any)
		a, _ := c["auto"].(bool)
		auto[c["name"].(string)] = a
	}
	if !auto["servidor"] || auto["raspberry"] || !auto["já automático"] {
		t.Fatalf("conversão: %v", auto)
	}
	evs, _ := s.events.List()
	if len(evs) != 1 || evs[0].Kind != "server-ip" || evs[0].Level != events.Info {
		t.Fatalf("aviso da troca: %+v", evs)
	}
}
