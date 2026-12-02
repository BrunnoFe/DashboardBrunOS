package hostaddr

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func routeFile(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "route")
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

const routes = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n" +
	"eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0\n" +
	"eth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\n"

func TestGateway(t *testing.T) {
	if got := Gateway(routeFile(t, routes)); got != "172.18.0.1" {
		t.Fatalf("Gateway = %q, quero 172.18.0.1", got)
	}
	if got := Gateway(routeFile(t, "Iface\tDestination\tGateway\n")); got != "" {
		t.Fatalf("sem rota padrão: %q", got)
	}
	if got := Gateway(filepath.Join(t.TempDir(), "nada")); got != "" {
		t.Fatalf("sem arquivo: %q", got)
	}
}

func TestPickLAN(t *testing.T) {
	if got := pickLAN([]string{"fe80::1", "8.8.8.8", "192.168.0.20"}); got != "192.168.0.20" {
		t.Fatalf("pickLAN = %q", got)
	}
	if got := pickLAN([]string{"1.1.1.1"}); got != "" {
		t.Fatalf("IP de fora não vale: %q", got)
	}
}

// O caso que motivou o pacote: o Runtipi ainda guarda o IP antigo, o server.lan já aponta para o novo.
func TestRefreshRedeNova(t *testing.T) {
	dials := []string{}
	r := &Resolver{InContainer: true, RouteFile: routeFile(t, routes),
		Lookup: func(_ context.Context, h string) ([]string, error) {
			if h != "server.lan" {
				t.Fatalf("procurou %q", h)
			}
			return []string{"192.168.0.20"}, nil
		},
		Dial: func(_ context.Context, a string) bool { dials = append(dials, a); return true },
	}
	r.Seen("192.168.1.50", "server.lan", 80)
	r.Refresh(context.Background())
	if r.Reach() != "172.18.0.1" {
		t.Fatalf("Reach = %q, quero o portão do Docker", r.Reach())
	}
	if r.Current() != "192.168.0.20" {
		t.Fatalf("Current = %q", r.Current())
	}
	if r.Named() != "192.168.0.20" {
		t.Fatalf("Named = %q, quero o IP atual", r.Named())
	}
	if len(dials) != 1 || dials[0] != "172.18.0.1:80" {
		t.Fatalf("conferiu o portão em %v", dials)
	}
}

func TestRefreshPortaoFechado(t *testing.T) {
	r := &Resolver{InContainer: true, RouteFile: routeFile(t, routes),
		Lookup: func(context.Context, string) ([]string, error) { return []string{"192.168.0.20"}, nil },
		Dial:   func(context.Context, string) bool { return false },
	}
	r.Seen("192.168.1.50", "server.lan", 80)
	r.Refresh(context.Background())
	if r.Reach() != "192.168.0.20" {
		t.Fatalf("portão fechado: Reach = %q, quero o IP atual", r.Reach())
	}
	// sem DNS também: sobra o IP do Runtipi
	r.Lookup = func(context.Context, string) ([]string, error) { return nil, errors.New("sem dns") }
	r.Refresh(context.Background())
	if r.Reach() != "192.168.1.50" || r.Current() != "" {
		t.Fatalf("sem DNS: Reach = %q, Current = %q", r.Reach(), r.Current())
	}
}

func TestForaDoContainerEOverride(t *testing.T) {
	r := &Resolver{RouteFile: routeFile(t, routes),
		Lookup: func(context.Context, string) ([]string, error) { return nil, errors.New("x") },
		Dial:   func(context.Context, string) bool { t.Fatal("fora do container não usa o portão"); return false },
	}
	r.Seen("192.168.1.50", "server.lan", 80)
	if r.Reach() != "192.168.1.50" {
		t.Fatalf("antes da primeira descoberta: %q", r.Reach())
	}
	r.Refresh(context.Background())
	if r.Reach() != "192.168.1.50" {
		t.Fatalf("fora do container: %q", r.Reach())
	}
	r.Override = "127.0.0.1"
	r.Refresh(context.Background())
	if r.Reach() != "127.0.0.1" {
		t.Fatalf("BRUNOS_SERVER_ADDR: %q", r.Reach())
	}
}
