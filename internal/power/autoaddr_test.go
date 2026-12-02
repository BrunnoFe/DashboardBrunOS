package power

import (
	"os"
	"path/filepath"
	"testing"

	"brunos/internal/sshknown"
)

// Instalação nova nasce no Endereço automático; um power.json antigo (sem os campos novos) não herda o
// automático sem passar pela conversão.
func TestAutoDefaults(t *testing.T) {
	dir := t.TempDir()
	if c := New(filepath.Join(dir, "novo.json"), "", nil, nil).Config(); !c.Auto || c.AddrVersion != 1 {
		t.Fatalf("instalação nova: %+v", c)
	}
	old := filepath.Join(dir, "antigo.json")
	if err := os.WriteFile(old, []byte(`{"threshold":20,"graceSec":120,"host":"192.168.1.50","port":22,"user":"brunos-power","testedAt":1700000000,"hostSetup":3}`), 0o600); err != nil {
		t.Fatal(err)
	}
	c := New(old, "", nil, nil).Config()
	if c.Auto || c.AddrVersion != 0 || c.Host != "192.168.1.50" {
		t.Fatalf("arquivo antigo: %+v", c)
	}
}

func TestMigrateAuto(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "power.json")
	if err := os.WriteFile(p, []byte(`{"threshold":20,"graceSec":120,"host":"192.168.1.50","port":22,"user":"brunos-power","testedAt":1700000000,"hostSetup":3}`), 0o600); err != nil {
		t.Fatal(err)
	}
	m := New(p, "", nil, nil)
	var adopted [2]string
	ok, err := m.MigrateAuto(func(h string, port int) bool { return h == "192.168.1.50" && port == 22 },
		func(from, to string) { adopted = [2]string{from, to} })
	if err != nil || !ok {
		t.Fatalf("MigrateAuto = %v, %v", ok, err)
	}
	c := m.Config()
	if !c.Auto || c.TestedAt != 1700000000 || !c.Target().Auto {
		t.Fatalf("convertido sem perder o teste: %+v", c)
	}
	if adopted != [2]string{"192.168.1.50:22", sshknown.AutoName + ":22"} {
		t.Fatalf("chave levada de %v", adopted)
	}
	// uma vez só
	if ok, _ := New(p, "", nil, nil).MigrateAuto(func(string, int) bool { return true }, nil); ok {
		t.Fatal("rodou de novo")
	}
	// no automático, o nome da última vez mudar não é mudar o destino (não pede senha nem teste novo)
	n := c
	n.Host = "192.168.0.20"
	if c.destChanged(n) {
		t.Fatal("automático: trocar o nome mostrado não muda o destino")
	}
	n.Auto = false
	if !c.destChanged(n) {
		t.Fatal("sair do automático muda o destino")
	}
}
