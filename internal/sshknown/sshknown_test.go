package sshknown

import (
	"context"
	"net"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"brunos/internal/store"
)

func TestAutoAddrs(t *testing.T) {
	old := AutoHosts
	t.Cleanup(func() { AutoHosts = old })
	AutoHosts = func() []string { return []string{"172.18.0.1", "192.168.0.20", ""} }

	if got := KnownAddr("192.168.0.20", 22, true); got != AutoName+":22" {
		t.Fatalf("automático guarda a chave num nome fixo: %q", got)
	}
	if got := KnownAddr("192.168.0.20", 2222, false); got != "192.168.0.20:2222" {
		t.Fatalf("fixo: %q", got)
	}
	want := []string{"172.18.0.1:22", "192.168.0.20:22", "192.168.1.50:22"}
	if got := DialAddrs("192.168.1.50", 22, true); !reflect.DeepEqual(got, want) {
		t.Fatalf("DialAddrs = %v", got)
	}
	if got := DialAddrs("10.0.0.5", 22, false); !reflect.DeepEqual(got, []string{"10.0.0.5:22"}) {
		t.Fatalf("fixo: %v", got)
	}
}

func TestDialTriesNext(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		if c, err := ln.Accept(); err == nil {
			c.Close()
		}
	}()
	dead, _ := net.Listen("tcp", "127.0.0.1:0")
	deadAddr := dead.Addr().String()
	dead.Close() // porta fechada: recusa na hora
	c, where, err := Dial(context.Background(), &net.Dialer{Timeout: time.Second}, []string{deadAddr, ln.Addr().String()})
	if err != nil || where != ln.Addr().String() {
		t.Fatalf("Dial = %q, %v", where, err)
	}
	c.Close()
}

func TestAdopt(t *testing.T) {
	s := New(filepath.Join(t.TempDir(), "known.json"))
	k := File{Version: 1, Hosts: map[string]Host{"192.168.1.50:22": {Type: "ssh-ed25519", Fingerprint: "SHA256:x", Key: "AAAA"}}}
	if err := store.WriteJSON(s.File, k, 0o600); err != nil {
		t.Fatal(err)
	}
	ok, err := s.Adopt("192.168.1.50:22", AutoName+":22")
	if err != nil || !ok {
		t.Fatalf("Adopt = %v, %v", ok, err)
	}
	got, _ := s.Load()
	if got.Hosts[AutoName+":22"].Key != "AAAA" {
		t.Fatalf("não copiou: %+v", got.Hosts)
	}
	if ok, _ := s.Adopt("192.168.1.50:22", AutoName+":22"); ok {
		t.Fatal("não sobrescreve uma chave já confirmada")
	}
}
