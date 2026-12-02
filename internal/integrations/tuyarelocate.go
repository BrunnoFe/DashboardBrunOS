package integrations

// Tomada Tuya que muda de IP (0.40.0, decisão 75): o roteador novo dá outro endereço à tomada e ela some.
// A tomada guarda o ID e a chave local, então dá para reencontrá-la na rede sem a nuvem: se ela parou de
// responder no IP salvo, procura na faixa da rede do servidor quem atende na porta das tomadas e responde
// com o mesmo ID e chave, e troca o IP salvo. Leve: com a tomada respondendo, é só a leitura de sempre
// (aproveita a leitura recente); a busca na rede acontece no máximo a cada 30 min por tomada.

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"brunos/internal/events"
)

const (
	relocateEvery = 10 * time.Minute // de quanto em quanto tempo conferir as tomadas
	relocateRetry = 30 * time.Minute // depois de uma busca sem achar, esperar isto
)

// RunRelocate confere as tomadas a cada relocateEvery até ctx acabar.
func (a *TuyaAssist) RunRelocate(ctx context.Context) {
	t := time.NewTicker(relocateEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			a.Relocate(ctx)
		}
	}
}

// Relocate procura de novo as tomadas que não respondem no IP salvo. Devolve quantas mudaram de IP.
func (a *TuyaAssist) Relocate(ctx context.Context) int {
	if a == nil || a.Hub == nil {
		return 0
	}
	moved := 0
	for _, it := range a.Hub.Store.List() {
		if it.Kind != "tuya" {
			continue
		}
		cfg, err := a.Hub.Store.Config(it)
		host, dev, ver := strings.TrimSpace(it.Options["host"]), strings.TrimSpace(it.Options["devid"]), strings.TrimSpace(it.Options["version"])
		if err != nil || dev == "" || len(cfg.Secret) != 16 {
			continue
		}
		if host != "" {
			sctx, cancel := context.WithTimeout(ctx, 20*time.Second)
			_, err := tuyaStatus(sctx, host, dev, cfg.Secret, ver, 5*time.Minute)
			cancel()
			if err == nil {
				continue // respondendo: nada a fazer
			}
		}
		a.mu.Lock()
		if a.relocTried == nil {
			a.relocTried = map[string]time.Time{}
		}
		last := a.relocTried[it.ID]
		due := time.Since(last) >= relocateRetry
		if due {
			a.relocTried[it.ID] = time.Now()
		}
		a.mu.Unlock()
		if !due {
			continue
		}
		ip, gotVer := a.findPlug(ctx, it.ID, host, dev, cfg.Secret, ver)
		if ip == "" {
			continue
		}
		if err := a.Hub.Store.SetTuyaHost(it.ID, ip, gotVer); err != nil {
			slog.Warn("tomada tuya: não deu para salvar o IP novo", "erro", err)
			continue
		}
		moved++
		slog.Info("tomada tuya: encontrada em outro IP", "nome", it.Name, "de", host, "para", ip)
		if a.Hub.Events != nil {
			a.Hub.Events.Emit(events.Event{Kind: "tuya-moved", Level: events.Info,
				Title: it.Name + ": novo endereço", Body: "A tomada mudou de IP (" + host + " → " + ip + ") e o BrunOS a encontrou sozinho."})
		}
	}
	return moved
}

// findPlug procura a tomada (ID e chave) na faixa da rede do servidor; devolve o IP e a versão que
// responderam. Pula o IP antigo e os de outras tomadas já cadastradas.
func (a *TuyaAssist) findPlug(ctx context.Context, id, oldHost, dev, key, ver string) (string, string) {
	var lan []string
	if a.LAN != nil {
		lan = a.LAN()
	}
	skip := map[string]bool{oldHost: true}
	for _, other := range a.Hub.Store.List() {
		if other.Kind == "tuya" && other.ID != id {
			skip[other.Options["host"]] = true
			lan = append(lan, other.Options["host"])
		}
	}
	prefixes := lanPrefixes(lan)
	if len(prefixes) == 0 {
		return "", ""
	}
	sctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	vers := []string{"3.5", "3.4", "3.3"}
	if ver != "" {
		vers = append([]string{ver}, vers...)
	}
	for _, ip := range openPorts(sctx, prefixes) {
		if skip[ip] {
			continue
		}
		for _, v := range vers {
			pctx, cancel := context.WithTimeout(sctx, tuyaProbeTimeout)
			dps, err := tuyaProbe(pctx, ip, dev, key, v)
			cancel()
			if err == nil && dps != nil {
				if v == "3.5" && ver == "" {
					v = "" // vazio já quer dizer 3.5
				}
				return ip, v
			}
			if sctx.Err() != nil {
				return "", ""
			}
		}
	}
	return "", ""
}
