package integrations

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

// Endereço automático (0.40.0): as buscas trocam o nome salvo pelo endereço do servidor de agora.
func TestEffectiveURL(t *testing.T) {
	old := AutoHost
	t.Cleanup(func() { AutoHost = old })
	AutoHost = func() string { return "192.168.0.20" }

	it := Integration{URL: "http://192.168.1.50:32400", Auto: true}
	if got := it.EffectiveURL(); got != "http://192.168.0.20:32400" {
		t.Fatalf("automático: %q", got)
	}
	it.URL = "https://server.lan/nextcloud"
	if got := it.EffectiveURL(); got != "https://192.168.0.20/nextcloud" {
		t.Fatalf("sem porta e com caminho: %q", got)
	}
	fixed := Integration{URL: "http://192.168.1.30:32400"}
	if got := fixed.EffectiveURL(); got != fixed.URL {
		t.Fatalf("fixo não muda: %q", got)
	}
	AutoHost = func() string { return "" }
	if got := it.EffectiveURL(); got != it.URL {
		t.Fatalf("sem endereço descoberto, usa o salvo: %q", got)
	}
}

// Ligar o automático num endereço que já era o servidor não pede o token de novo; ir para outro
// computador pede.
func TestAutoKeepsSecret(t *testing.T) {
	oldH, oldS := AutoHost, ServerHosts
	t.Cleanup(func() { AutoHost, ServerHosts = oldH, oldS })
	AutoHost = func() string { return "172.18.0.1" }
	ServerHosts = func() []string { return []string{"192.168.0.20", "server.lan"} }

	st := NewStore("", testBox(t))
	tok := "token-do-plex"
	it, err := st.Add(Input{Kind: "plex", URL: "http://192.168.0.20:32400", Secret: &tok})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Update(it.ID, Input{URL: "http://192.168.0.20:32400", Auto: true}); err != nil {
		t.Fatalf("ligar o automático no mesmo servidor: %v", err)
	}
	got, _ := st.Get(it.ID)
	if !got.Auto {
		t.Fatal("não ficou no automático")
	}
	if _, err := st.Update(it.ID, Input{URL: "http://server.lan:32400", Auto: true}); err != nil {
		t.Fatalf("o nome mostrado mudou, continua o servidor: %v", err)
	}
	if _, err := st.Update(it.ID, Input{URL: "http://192.168.1.30:32400"}); err == nil {
		t.Fatal("outro computador deveria pedir o token de novo")
	}
}

func TestMigrateAutoOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "integrations.json")
	st := NewStore(path, testBox(t))
	tok := "x"
	a, _ := st.Add(Input{Kind: "plex", URL: "http://192.168.1.50:32400", Secret: &tok})
	b, _ := st.Add(Input{Kind: "immich", URL: "http://192.168.1.30:2283", Secret: &tok})
	self := func(host string, port int) bool { return host == "192.168.1.50" && port == 32400 }
	n, err := st.MigrateAuto(self)
	if err != nil || n != 1 {
		t.Fatalf("convertidas = %d, %v", n, err)
	}
	if ga, _ := st.Get(a.ID); !ga.Auto {
		t.Fatal("a do IP antigo deveria ficar automática")
	}
	if gb, _ := st.Get(b.ID); gb.Auto {
		t.Fatal("a de outro computador não muda")
	}
	// relida do disco: não converte de novo (o Bruno pode ter desligado o automático de propósito)
	st2 := NewStore(path, testBox(t))
	_, _ = st2.Update(a.ID, Input{URL: "http://192.168.1.50:32400"})
	if n, _ := st2.MigrateAuto(func(string, int) bool { return true }); n != 0 {
		t.Fatalf("rodou de novo: %d", n)
	}
}

// A tomada mudou de IP com o roteador novo: o BrunOS acha pelo ID e pela chave e troca o IP salvo.
func TestRelocatePlug(t *testing.T) {
	oldOpen, oldProbe, oldRetry := tuyaPortOpen, tuyaProbe, tuyaRetry
	t.Cleanup(func() { tuyaPortOpen, tuyaProbe, tuyaRetry = oldOpen, oldProbe, oldRetry })
	tuyaRetry = time.Millisecond
	tuyaPortOpen = func(_ context.Context, ip string) bool { return ip == "192.168.0.40" || ip == "192.168.0.41" }
	tuyaProbe = func(_ context.Context, ip, dev, key, ver string) (map[string]any, error) {
		if ip == "192.168.0.40" && dev == "bf123456" && key == "0123456789abcdef" && ver == "3.4" {
			return map[string]any{"19": 120.0}, nil
		}
		return nil, ferr("não")
	}
	st := NewStore("", testBox(t))
	key := "0123456789abcdef"
	// 127.0.0.1 recusa na hora (ninguém escuta na porta das tomadas): faz o papel do IP antigo
	it, err := st.Add(Input{Kind: "tuya", Name: "Tomada", Secret: &key, Options: map[string]string{"host": "127.0.0.1", "devid": "bf123456", "version": "3.4"}})
	if err != nil {
		t.Fatal(err)
	}
	a := &TuyaAssist{Hub: NewHub(st, nil, nil), LAN: func() []string { return []string{"192.168.0.20"} }}
	if n := a.Relocate(context.Background()); n != 1 {
		t.Fatalf("mudou %d tomadas", n)
	}
	got, _ := st.Get(it.ID)
	if got.Options["host"] != "192.168.0.40" || got.Options["version"] != "3.4" {
		t.Fatalf("salvou %v", got.Options)
	}
	// logo depois, sem resposta de novo: não procura antes dos 30 min
	_ = st.SetTuyaHost(it.ID, "127.0.0.1", "3.4")
	if n := a.Relocate(context.Background()); n != 0 {
		t.Fatalf("procurou de novo antes da hora: %d", n)
	}
}
