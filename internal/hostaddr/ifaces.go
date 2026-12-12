package hostaddr

// Placas de rede do servidor (0.40.1, decisão 76). O IP atual sai daqui, e não do DNS: de dentro do
// container o domínio local pode responder um IP velho (foi o que aconteceu na troca de roteador), mas as
// placas de rede do servidor nunca mentem. O BrunOS já monta o /proc do servidor (widget de rede); o
// /proc/1/net de lá mostra a rede do servidor, não a do container:
//
//   - route: as rotas (qual placa leva ao roteador, a rota padrão, e a faixa de cada placa);
//   - fib_trie: os endereços do próprio servidor (linhas "/32 host LOCAL").

import (
	"bufio"
	"encoding/hex"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// Iface é uma placa de rede do servidor com um IP da rede de casa.
type Iface struct {
	Name    string `json:"name"`
	IP      string `json:"ip"`
	Default bool   `json:"default,omitempty"` // é a placa que leva ao roteador (rota padrão)

	metric int  // preferência do sistema entre as rotas padrão (menor ganha)
	onGW   bool // o IP está na mesma faixa do roteador (placa com dois IPs: o certo vem primeiro)
}

// placas que não são a rede de casa: o próprio servidor, Docker, VPNs e máquinas virtuais
var skipPrefix = []string{"docker", "br-", "veth", "virbr", "tailscale", "zt", "wg", "tun", "tap", "cni",
	"flannel", "vxlan", "kube", "podman", "lxc", "lxd", "cali", "weave"}

func skipIface(name string) bool {
	if name == "lo" {
		return true
	}
	for _, p := range skipPrefix {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

type route struct {
	iface    string
	dst, msk uint32
	gw       uint32
	metric   int
}

// HostNet lê as placas do servidor em dir (o /proc/1/net do servidor). Devolve as placas da rede de casa
// (a que leva ao roteador primeiro) e todos os IPv4 do servidor (para saber o que é "este servidor").
// Sem os arquivos, devolve nada.
func HostNet(dir string) (ifaces []Iface, all []string) {
	if dir == "" {
		return nil, nil
	}
	routes := readRoutes(filepath.Join(dir, "route"))
	locals := readLocals(filepath.Join(dir, "fib_trie"))
	if len(locals) == 0 {
		return nil, nil
	}
	defaults := map[string]route{} // placa → rota padrão preferida
	for _, r := range routes {
		if r.dst == 0 && r.msk == 0 {
			if d, ok := defaults[r.iface]; !ok || r.metric < d.metric {
				defaults[r.iface] = r
			}
		}
	}
	for _, ip := range locals {
		all = append(all, ip)
		v := ip4(net.ParseIP(ip))
		// a placa do IP é a da faixa mais específica que contém o IP
		best, bestBits := "", -1
		for _, r := range routes {
			if r.msk == 0 || v&r.msk != r.dst {
				continue
			}
			if b := bits(r.msk); b > bestBits {
				best, bestBits = r.iface, b
			}
		}
		if best == "" || skipIface(best) || !net.ParseIP(ip).IsPrivate() {
			continue
		}
		f := Iface{Name: best, IP: ip}
		if d, ok := defaults[best]; ok {
			f.Default, f.metric = true, d.metric
			if bestBits >= 0 {
				msk := uint32(0xffffffff) << (32 - bestBits)
				f.onGW = d.gw != 0 && d.gw&msk == v&msk
			}
		}
		ifaces = append(ifaces, f)
	}
	sort.SliceStable(ifaces, func(i, j int) bool {
		a, b := ifaces[i], ifaces[j]
		switch {
		case a.Default != b.Default:
			return a.Default
		case a.Default && a.metric != b.metric:
			return a.metric < b.metric
		case a.onGW != b.onGW:
			return a.onGW
		case a.Name != b.Name:
			return a.Name < b.Name
		}
		return a.IP < b.IP
	})
	return ifaces, all
}

// pickIface escolhe o IP atual: a placa escolhida em Configurações (pin) ou, sem ela, a que leva ao
// roteador. missing = a placa escolhida não está com IP (aí vale a automática).
func pickIface(ifs []Iface, pin string) (ip string, missing bool) {
	if pin != "" {
		for _, f := range ifs {
			if f.Name == pin {
				return f.IP, false
			}
		}
		missing = true
	}
	for _, f := range ifs {
		if f.Default {
			return f.IP, missing
		}
	}
	if len(ifs) == 1 { // servidor sem internet, com uma placa só
		return ifs[0].IP, missing
	}
	return "", missing
}

// readRoutes lê /proc/net/route (endereços em hexadecimal com os bytes ao contrário).
func readRoutes(p string) []route {
	f, err := os.Open(p)
	if err != nil {
		return nil
	}
	defer f.Close()
	var out []route
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fs := strings.Fields(sc.Text())
		if len(fs) < 8 || fs[0] == "Iface" {
			continue
		}
		flags, err := strconv.ParseUint(fs[3], 16, 32)
		if err != nil || flags&1 == 0 { // só rotas ligadas (RTF_UP)
			continue
		}
		dst, ok1 := hexIP(fs[1])
		gw, ok2 := hexIP(fs[2])
		msk, ok3 := hexIP(fs[7])
		metric, _ := strconv.Atoi(fs[6])
		if ok1 && ok2 && ok3 {
			out = append(out, route{iface: fs[0], dst: dst & msk, msk: msk, gw: gw, metric: metric})
		}
	}
	return out
}

// readLocals lê os IPv4 do próprio servidor em /proc/net/fib_trie (sem repetir e sem 127.x).
func readLocals(p string) []string {
	f, err := os.Open(p)
	if err != nil {
		return nil
	}
	defer f.Close()
	seen := map[string]bool{}
	var out []string
	last := ""
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if rest, ok := strings.CutPrefix(line, "|-- "); ok {
			last = strings.TrimSpace(rest)
			continue
		}
		if strings.HasPrefix(line, "/32 host LOCAL") && last != "" && !seen[last] {
			ip := net.ParseIP(last)
			if ip != nil && ip.To4() != nil && !ip.IsLoopback() {
				seen[last] = true
				out = append(out, ip.To4().String())
			}
		}
	}
	return out
}

func hexIP(s string) (uint32, bool) {
	b, err := hex.DecodeString(s)
	if err != nil || len(b) != 4 {
		return 0, false
	}
	return uint32(b[3])<<24 | uint32(b[2])<<16 | uint32(b[1])<<8 | uint32(b[0]), true
}

func ip4(ip net.IP) uint32 {
	v := ip.To4()
	if v == nil {
		return 0
	}
	return uint32(v[0])<<24 | uint32(v[1])<<16 | uint32(v[2])<<8 | uint32(v[3])
}

func bits(msk uint32) int {
	n := 0
	for msk&0x80000000 != 0 {
		n++
		msk <<= 1
	}
	return n
}
