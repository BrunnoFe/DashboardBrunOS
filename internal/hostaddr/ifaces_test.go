package hostaddr

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// hx escreve um IPv4 como no /proc/net/route (hexadecimal, bytes ao contrário).
func hx(ip string) string {
	v := net.ParseIP(ip).To4()
	return fmt.Sprintf("%02X%02X%02X%02X", v[3], v[2], v[1], v[0])
}

type rt struct {
	iface, dst, gw, mask string
	metric               int
}

// netDir monta um /proc/1/net de mentira com as rotas e os IPs do servidor.
func netDir(t *testing.T, routes []rt, locals []string) string {
	t.Helper()
	d := t.TempDir()
	var b strings.Builder
	b.WriteString("Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n")
	for _, r := range routes {
		flags := "0001"
		if r.gw != "0.0.0.0" {
			flags = "0003"
		}
		fmt.Fprintf(&b, "%s\t%s\t%s\t%s\t0\t0\t%d\t%s\t0\t0\t0\n", r.iface, hx(r.dst), hx(r.gw), flags, r.metric, hx(r.mask))
	}
	if err := os.WriteFile(filepath.Join(d, "route"), []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	var f strings.Builder
	f.WriteString("Main:\n  +-- 0.0.0.0/0 3 0 5\n     |-- 0.0.0.0\n        /0 universe UNICAST\n")
	f.WriteString("     |-- 127.0.0.1\n        /32 host LOCAL\n")
	for _, ip := range locals {
		fmt.Fprintf(&f, "     +-- %s/24 2 0 2\n        |-- %s\n           /32 host LOCAL\n        |-- %s.255\n           /32 link BROADCAST\n", ip, ip, ip[:strings.LastIndex(ip, ".")])
	}
	f.WriteString("Local:\n")
	for _, ip := range locals { // o arquivo repete os IPs na tabela Local
		fmt.Fprintf(&f, "        |-- %s\n           /32 host LOCAL\n", ip)
	}
	if err := os.WriteFile(filepath.Join(d, "fib_trie"), []byte(f.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	return d
}

// O servidor do caso real: cabo com o IP novo e um IP fixo antigo que ficou, Wi-Fi de reserva, Docker e
// Tailscale.
func casaDir(t *testing.T) string {
	return netDir(t, []rt{
		{"eth0", "0.0.0.0", "192.168.0.1", "0.0.0.0", 100},
		{"wlan0", "0.0.0.0", "192.168.0.1", "0.0.0.0", 600},
		{"eth0", "192.168.0.0", "0.0.0.0", "255.255.255.0", 100},
		{"eth0", "192.168.1.0", "0.0.0.0", "255.255.255.0", 0},
		{"wlan0", "192.168.0.0", "0.0.0.0", "255.255.255.0", 600},
		{"docker0", "172.17.0.0", "0.0.0.0", "255.255.0.0", 0},
		{"br-1a2b3c", "172.18.0.0", "0.0.0.0", "255.255.0.0", 0},
	}, []string{"192.168.1.56", "192.168.0.16", "172.17.0.1", "172.18.0.1", "100.101.102.103"})
}

func TestHostNet(t *testing.T) {
	ifs, all := HostNet(casaDir(t))
	if len(all) != 5 {
		t.Fatalf("todos os IPs do servidor: %v", all)
	}
	got := []string{}
	for _, f := range ifs {
		got = append(got, fmt.Sprintf("%s=%s:%v", f.Name, f.IP, f.Default))
	}
	// eth0 tem dois IPs: o da faixa do roteador vem primeiro; Docker e Tailscale ficam de fora.
	// (o wlan0 deste servidor de mentira não tem IP próprio: a faixa 18 fica com a placa de menor métrica)
	want := "eth0=192.168.0.16:true eth0=192.168.1.56:true"
	if strings.Join(got, " ") != want {
		t.Fatalf("placas = %v, quero %s", got, want)
	}
	if ip, miss := pickIface(ifs, ""); ip != "192.168.0.16" || miss {
		t.Fatalf("automático: %q %v", ip, miss)
	}
	if ip, _ := HostNet(""); ip != nil {
		t.Fatalf("sem pasta: %v", ip)
	}
	if ifs, all := HostNet(t.TempDir()); ifs != nil || all != nil {
		t.Fatalf("sem arquivos: %v %v", ifs, all)
	}
}

func TestPickIfaceEscolhida(t *testing.T) {
	ifs, _ := HostNet(netDir(t, []rt{
		{"eth0", "0.0.0.0", "192.168.0.1", "0.0.0.0", 100},
		{"wlan0", "0.0.0.0", "10.0.0.1", "0.0.0.0", 600},
		{"eth0", "192.168.0.0", "0.0.0.0", "255.255.255.0", 100},
		{"wlan0", "10.0.0.0", "0.0.0.0", "255.255.255.0", 600},
	}, []string{"192.168.0.16", "10.0.0.5"}))
	if len(ifs) != 2 || ifs[0].Name != "eth0" || ifs[1].Name != "wlan0" {
		t.Fatalf("ordem das placas (menor métrica primeiro): %+v", ifs)
	}
	if ip, miss := pickIface(ifs, "wlan0"); ip != "10.0.0.5" || miss {
		t.Fatalf("escolhida: %q %v", ip, miss)
	}
	// a placa escolhida sumiu: volta para a automática e avisa
	if ip, miss := pickIface(ifs, "enp3s0"); ip != "192.168.0.16" || !miss {
		t.Fatalf("placa sumida: %q %v", ip, miss)
	}
	if ip, _ := pickIface([]Iface{{Name: "eth0", IP: "192.168.0.9"}}, ""); ip != "192.168.0.9" {
		t.Fatalf("uma placa só, sem internet: %q", ip)
	}
	if ip, _ := pickIface([]Iface{{Name: "a", IP: "10.0.0.1"}, {Name: "b", IP: "10.0.1.1"}}, ""); ip != "" {
		t.Fatalf("duas placas sem rota padrão não dá para adivinhar: %q", ip)
	}
}

// O defeito da 0.40.0: de dentro do container o server.lan responde o IP antigo. O IP atual tem de vir
// das placas, e o DNS velho só vira aviso.
func TestRefreshDNSVelho(t *testing.T) {
	r := &Resolver{InContainer: true, RouteFile: routeFile(t, routes), NetDir: netDir(t, []rt{
		{"eth0", "0.0.0.0", "192.168.0.1", "0.0.0.0", 100},
		{"eth0", "192.168.0.0", "0.0.0.0", "255.255.255.0", 100},
	}, []string{"192.168.0.16"}),
		Lookup: func(context.Context, string) ([]string, error) { return []string{"192.168.1.56"}, nil },
		Dial:   func(context.Context, string) bool { return true },
	}
	r.Seen("192.168.0.16", "server.lan", 80)
	r.Refresh(context.Background())
	if r.Current() != "192.168.0.16" || r.Source() != FromIface {
		t.Fatalf("Current = %q (%s), quero o IP da placa", r.Current(), r.Source())
	}
	if r.Named() != "192.168.0.16" {
		t.Fatalf("Named = %q", r.Named())
	}
	if r.DNS() != "192.168.1.56" || r.IsServerIP(r.DNS()) {
		t.Fatalf("DNS = %q devia ser notado como velho", r.DNS())
	}
	if r.Reach() != "172.18.0.1" {
		t.Fatalf("Reach = %q", r.Reach())
	}
}

// A troca de IP com o servidor desligado (troca de roteador): notada ao ligar, pelo arquivo do último IP.
func TestTrocaDeIP(t *testing.T) {
	state := filepath.Join(t.TempDir(), "server-addr.json")
	if err := os.WriteFile(state, []byte(`{"ip":"192.168.1.56","at":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	dir := netDir(t, []rt{
		{"eth0", "0.0.0.0", "192.168.0.1", "0.0.0.0", 100},
		{"eth0", "192.168.0.0", "0.0.0.0", "255.255.255.0", 100},
	}, []string{"192.168.0.16"})
	var changes []string
	mk := func() *Resolver {
		return &Resolver{NetDir: dir, StateFile: state,
			Lookup:   func(context.Context, string) ([]string, error) { return nil, errors.New("x") },
			OnChange: func(_ context.Context, old, cur string) { changes = append(changes, old+"→"+cur) },
		}
	}
	r := mk()
	r.Refresh(context.Background())
	r.Refresh(context.Background()) // a mesma rede: nada de novo
	if strings.Join(changes, ",") != "192.168.1.56→192.168.0.16" {
		t.Fatalf("trocas = %v", changes)
	}
	mk().Refresh(context.Background()) // reiniciou: o arquivo já tem o IP novo
	if len(changes) != 1 {
		t.Fatalf("depois de reiniciar avisou de novo: %v", changes)
	}
}

func TestTrocaPrimeiraVez(t *testing.T) {
	// sem arquivo (vindo da 0.40.0): o IP do Runtipi conta como o anterior se não for mais do servidor
	dir := netDir(t, []rt{
		{"eth0", "0.0.0.0", "192.168.0.1", "0.0.0.0", 100},
		{"eth0", "192.168.0.0", "0.0.0.0", "255.255.255.0", 100},
	}, []string{"192.168.0.16"})
	var changes []string
	r := &Resolver{NetDir: dir, StateFile: filepath.Join(t.TempDir(), "a.json"),
		Lookup:   func(context.Context, string) ([]string, error) { return nil, errors.New("x") },
		OnChange: func(_ context.Context, old, cur string) { changes = append(changes, old+"→"+cur) },
	}
	r.Seen("192.168.1.56", "server.lan", 80)
	r.Refresh(context.Background())
	if strings.Join(changes, ",") != "192.168.1.56→192.168.0.16" {
		t.Fatalf("trocas = %v", changes)
	}

	// Runtipi já com o IP certo: nenhuma troca
	changes = nil
	r2 := &Resolver{NetDir: dir, StateFile: filepath.Join(t.TempDir(), "b.json"),
		Lookup:   func(context.Context, string) ([]string, error) { return nil, errors.New("x") },
		OnChange: func(_ context.Context, old, cur string) { changes = append(changes, old+"→"+cur) },
	}
	r2.Seen("192.168.0.16", "server.lan", 80)
	r2.Refresh(context.Background())
	if len(changes) != 0 {
		t.Fatalf("sem troca de verdade: %v", changes)
	}
}

func TestTrocaDePlacaNaoEhTrocaDeIP(t *testing.T) {
	// trocar a placa escolhida muda o IP atual, mas o anterior continua sendo do servidor
	dir := netDir(t, []rt{
		{"eth0", "0.0.0.0", "192.168.0.1", "0.0.0.0", 100},
		{"wlan0", "0.0.0.0", "10.0.0.1", "0.0.0.0", 600},
		{"eth0", "192.168.0.0", "0.0.0.0", "255.255.255.0", 100},
		{"wlan0", "10.0.0.0", "0.0.0.0", "255.255.255.0", 600},
	}, []string{"192.168.0.16", "10.0.0.5"})
	pin := ""
	var changes []string
	r := &Resolver{NetDir: dir, StateFile: filepath.Join(t.TempDir(), "s.json"), Pin: func() string { return pin },
		Lookup:   func(context.Context, string) ([]string, error) { return nil, errors.New("x") },
		OnChange: func(_ context.Context, old, cur string) { changes = append(changes, old+"→"+cur) },
	}
	r.Refresh(context.Background())
	pin = "wlan0"
	r.Refresh(context.Background())
	if r.Current() != "10.0.0.5" || len(changes) != 0 {
		t.Fatalf("Current = %q, trocas = %v", r.Current(), changes)
	}
	pin = "enp3s0"
	r.Refresh(context.Background())
	if r.Current() != "192.168.0.16" || r.PinMissing() != "enp3s0" {
		t.Fatalf("placa sumida: Current = %q, PinMissing = %q", r.Current(), r.PinMissing())
	}
}
