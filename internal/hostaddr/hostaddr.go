// Package hostaddr é o Endereço automático (0.40.0, decisão 75; termos em CONTEXT.md): como o BrunOS
// chega ao próprio servidor sem depender do IP que o Runtipi guardou, que fica velho quando a rede, o
// roteador ou o IP mudam.
//
//   - Caminho interno (Reach): de dentro do container, o servidor é sempre o "portão" da rede do Docker
//     (a rota padrão em /proc/net/route, ex.: 172.18.0.1). Esse endereço não muda com a rede de casa. As
//     checagens dos apps, as Integrações automáticas e o SSH do próprio servidor vão por ele. Se o portão
//     não responder, vale o IP atual; por último, o IP do Runtipi.
//   - IP atual (Current): para onde o domínio local do Runtipi (server.lan) aponta. É o que aparece na
//     tela e serve para avisar quando o IP do Runtipi ficou velho.
//
// Tudo é descoberto em segundo plano, a cada 2 minutos; quem pergunta recebe a resposta guardada na hora,
// sem esperar rede nem DNS.
package hostaddr

import (
	"bufio"
	"context"
	"encoding/hex"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Every é o intervalo entre as descobertas.
const Every = 2 * time.Minute

// Resolver guarda as respostas do Endereço automático.
type Resolver struct {
	Override    string // BRUNOS_SERVER_ADDR: endereço fixo para chegar ao servidor (testes, instalação diferente)
	InContainer bool   // rodando dentro do Docker (existe /.dockerenv)
	RouteFile   string // padrão /proc/net/route

	// trocáveis nos testes
	Dial   func(ctx context.Context, addr string) bool
	Lookup func(ctx context.Context, host string) ([]string, error)

	mu        sync.Mutex
	runtipiIP string
	domain    string
	port      int // porta do Traefik (http), usada para conferir se o portão responde
	reach     string
	current   string
	kick      chan struct{}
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
	if changed && r.kick != nil {
		select {
		case r.kick <- struct{}{}:
		default:
		}
	}
}

// Run descobre de novo a cada Every (ou logo depois de Seen mudar) até ctx acabar.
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

	current := ""
	if domain != "" && domain != "tipi.lan" {
		lctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		addrs, err := r.lookup(lctx, domain)
		cancel()
		if err == nil {
			current = pickLAN(addrs)
		}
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
	r.reach, r.current = reach, current
	r.mu.Unlock()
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

// Current é o IP atual do servidor na rede de casa ("" = o DNS não respondeu).
func (r *Resolver) Current() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.current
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
