package power

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"brunos/internal/hostcmd"
	"brunos/internal/sshknown"
)

// Register liga as rotas /api/power*. wrap aplica autenticação e CSRF.
func (m *Monitor) Register(mux *http.ServeMux, wrap func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/power", wrap(m.hGet))
	mux.HandleFunc("PUT /api/power/config", wrap(m.hConfig))
	mux.HandleFunc("POST /api/power/cancel", wrap(m.hCancel))
	mux.HandleFunc("GET /api/power/setup", wrap(m.hSetup))
	mux.HandleFunc("POST /api/power/test", wrap(m.hTest))
	mux.HandleFunc("POST /api/power/charge", wrap(m.hCharge))
	mux.HandleFunc("POST /api/power/manual/cancel", wrap(m.hManualCancel))
	// POST /api/power/manual (pede a senha) fica em main.go, que confere a senha do BrunOS
}

// HandleManual responde ao pedido de desligar/reiniciar depois de a senha ter sido conferida.
func (m *Monitor) HandleManual(w http.ResponseWriter, r *http.Request, action string) {
	cur, err := m.RequestManual(r.Context(), action)
	switch {
	case err == nil:
		writeJSON(w, 200, map[string]any{"manual": cur})
	case errors.Is(err, ErrHostNotReady):
		writeJSON(w, 409, map[string]any{"error": err.Error(), "setup": true})
	case errors.Is(err, ErrBadAction):
		writeJSON(w, 400, map[string]string{"error": err.Error()})
	case errors.Is(err, ErrManualBusy):
		writeJSON(w, 409, map[string]any{"error": err.Error(), "manual": m.ManualStatus()})
	default:
		writeJSON(w, 502, map[string]string{"error": err.Error()})
	}
}

func (m *Monitor) hManualCancel(w http.ResponseWriter, r *http.Request) {
	err := m.CancelManual(r.Context())
	switch {
	case err == nil:
		writeJSON(w, 200, map[string]any{"manual": nil})
	case errors.Is(err, ErrNoManual):
		writeJSON(w, 409, map[string]string{"error": err.Error()})
	case errors.Is(err, ErrHostNotReady):
		writeJSON(w, 409, map[string]any{"error": err.Error(), "setup": true})
	default:
		writeJSON(w, 502, map[string]string{"error": err.Error()})
	}
}

// hCharge aplica o limite de carga ({limit}) ou a proteção ({protect: "on"|"off"}), ou
// procura de novo o que o notebook oferece ({detect: true}).
func (m *Monitor) hCharge(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Limit   int    `json:"limit"`
		Protect string `json:"protect"`
		Detect  bool   `json:"detect"`
	}
	if err := decode(r, &body); err != nil {
		writeJSON(w, 400, map[string]string{"error": "requisição inválida"})
		return
	}
	if body.Detect {
		m.DetectCharge()
		writeJSON(w, 200, map[string]any{"charge": m.ChargeInfo()})
		return
	}
	info, err := m.SetCharge(r.Context(), body.Limit, body.Protect)
	if err != nil {
		writeJSON(w, 400, map[string]any{"error": err.Error(), "charge": info})
		return
	}
	writeJSON(w, 200, map[string]any{"charge": info})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func decode(r *http.Request, v any) error {
	return json.NewDecoder(io.LimitReader(r.Body, 8<<10)).Decode(v)
}

func (m *Monitor) suggested() string {
	c := m.Config()
	if c.Auto && m.SuggestHost != nil { // no automático, o nome de agora (o IP muda)
		if h := m.SuggestHost(); h != "" {
			return h
		}
	}
	if c.Host != "" {
		return c.Host
	}
	if m.SuggestHost != nil {
		return m.SuggestHost()
	}
	return ""
}

func (m *Monitor) hGet(w http.ResponseWriter, r *http.Request) {
	keyReady := m.runner != nil && m.runner.HasKey()
	writeJSON(w, 200, map[string]any{
		"config": m.Config(), "status": m.Status(), "outages": m.Outages(), "drainW": m.DrainW(),
		"keyReady": keyReady, "suggestedHost": m.suggested(), "needsUpdate": m.Config().NeedsUpdate(),
		"charge": m.ChargeInfo(), "hostReady": m.HostReady(), "manual": m.ManualStatus(),
	})
}

func (m *Monitor) hConfig(w http.ResponseWriter, r *http.Request) {
	var c Config
	if err := decode(r, &c); err != nil {
		writeJSON(w, 400, map[string]string{"error": "requisição inválida"})
		return
	}
	c.Host = strings.TrimSpace(c.Host)
	// mudar para onde vai o SSH do script do servidor pede a senha do BrunOS (quem trocasse o destino
	// receberia a Senha de configuração nos próximos pedidos)
	if cur := m.Config(); cur.destChanged(c) && m.Elevated != nil && !m.Elevated(r) {
		writeJSON(w, 403, map[string]any{"error": "digite a senha do BrunOS para continuar", "reauth": true})
		return
	}
	if err := m.SetConfig(c); err != nil {
		writeJSON(w, 400, map[string]string{"error": err.Error()})
		return
	}
	slog.Info("energia: configuração alterada", "ligado", c.Enabled, "limite", c.Threshold, "simulacao", c.Simulate)
	writeJSON(w, 200, map[string]any{"config": m.Config(), "status": m.Status()})
}

func (m *Monitor) hCancel(w http.ResponseWriter, r *http.Request) {
	if err := m.Cancel(); err != nil {
		writeJSON(w, 409, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, 200, map[string]any{"status": m.Status()})
}

// SetupCommands monta os comandos que o usuário cola no servidor para criar o usuário dedicado.
func SetupCommands(user, authorizedLine string) string {
	home := "/home/" + user
	return strings.Join(append([]string{
		"sudo useradd --system --create-home --shell /bin/sh " + user,
		"sudo usermod -p '*' " + user,
		"sudo install -d -m 700 -o " + user + " -g " + user + " " + home + "/.ssh",
	}, keyAndSudoers(user, authorizedLine)...), "\n")
}

// UpdateCommands atualiza um servidor já configurado (usuário existente) para a versão atual:
// instala o script e reescreve a linha do authorized_keys (chave nova) e a do sudoers.
func UpdateCommands(user, authorizedLine string) string {
	return strings.Join(keyAndSudoers(user, authorizedLine), "\n")
}

// RuntipiHost é a pasta do Runtipi no servidor (BRUNOS_RUNTIPI_HOST, o mesmo caminho do formulário do
// app). Entra em /etc/brunos-host.conf para o script achar o runtipi-cli (atualizar apps, script 6).
var RuntipiHost string

var hostPathRe = regexp.MustCompile(`^/[A-Za-z0-9._/-]{1,200}$`)

// runtipiConf é a linha que grava a pasta do Runtipi para o script (vazia se o caminho não serve).
func runtipiConf() []string {
	p := strings.TrimRight(strings.TrimSpace(RuntipiHost), "/")
	if !hostPathRe.MatchString(p) || strings.Contains(p, "..") {
		return nil
	}
	return []string{"echo 'RUNTIPI=" + p + "' | sudo tee /etc/brunos-host.conf >/dev/null"}
}

func keyAndSudoers(user, authorizedLine string) []string {
	home := "/home/" + user
	return append([]string{
		// o script vai num heredoc com aspas ('EOF'): nada dentro dele é interpretado ao colar
		"sudo tee " + hostcmd.ScriptPath + " >/dev/null <<'EOF'\n" + strings.TrimRight(hostcmd.HostScript, "\n") + "\nEOF",
		"sudo chown root:root " + hostcmd.ScriptPath,
		"sudo chmod 755 " + hostcmd.ScriptPath,
		"echo '" + authorizedLine + "' | sudo tee " + home + "/.ssh/authorized_keys >/dev/null",
		"sudo chown " + user + ":" + user + " " + home + "/.ssh/authorized_keys",
		"sudo chmod 600 " + home + "/.ssh/authorized_keys",
		"echo '" + user + " ALL=(root) NOPASSWD: " + hostcmd.ScriptPath + "' | sudo tee /etc/sudoers.d/" + user + " >/dev/null",
		"sudo chmod 440 /etc/sudoers.d/" + user,
		"sudo visudo -c",
	}, runtipiConf()...)
}

func (m *Monitor) hSetup(w http.ResponseWriter, r *http.Request) {
	if m.runner == nil {
		writeJSON(w, 503, map[string]string{"error": "comandos no servidor indisponíveis"})
		return
	}
	line, fp, err := m.runner.PublicKey()
	if err != nil {
		slog.Error("energia: chave do BrunOS", "erro", err)
		writeJSON(w, 500, map[string]string{"error": "não foi possível criar a chave do BrunOS"})
		return
	}
	auth, _ := m.runner.AuthorizedLine()
	user := m.Config().User
	writeJSON(w, 200, map[string]any{
		"publicKey": line, "fingerprint": fp, "authorizedLine": auth, "user": user,
		"commands": SetupCommands(user, auth), "updateCommands": UpdateCommands(user, auth),
		"command": hostcmd.ScriptPath, "suggestedHost": m.suggested(),
	})
}

func (m *Monitor) hTest(w http.ResponseWriter, r *http.Request) {
	if m.runner == nil {
		writeJSON(w, 503, map[string]string{"error": "comandos no servidor indisponíveis"})
		return
	}
	var body struct {
		Host  string `json:"host"`
		Port  int    `json:"port"`
		User  string `json:"user"`
		Trust string `json:"trust"`
		Auto  bool   `json:"auto"`
	}
	if err := decode(r, &body); err != nil {
		writeJSON(w, 400, map[string]string{"error": "requisição inválida"})
		return
	}
	t := hostcmd.Target{Host: strings.TrimSpace(body.Host), Port: body.Port, User: strings.TrimSpace(body.User), Auto: body.Auto}
	if t.Port == 0 {
		t.Port = 22
	}
	if t.User == "" {
		t.User = hostcmd.DefaultUser
	}
	if !t.Ready() || (t.Host != "" && !HostOK(t.Host)) || t.Port < 1 || t.Port > 65535 || !userRe.MatchString(t.User) || len(body.Trust) > 128 {
		writeJSON(w, 400, map[string]string{"error": "endereço, porta ou usuário do servidor inválido"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	err := m.runner.Test(ctx, t, body.Trust)
	var unk *sshknown.UnknownHostError
	var mis *sshknown.HostKeyMismatchError
	switch {
	case err == nil:
		if err := m.MarkTested(t); err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		slog.Info("energia: teste de conexão passou", "destino", sshknown.Addr(t.Host, t.Port), "automatico", t.Auto, "usuario", t.User)
		writeJSON(w, 200, map[string]any{"ok": true, "config": m.Config()})
	case errors.As(err, &unk):
		writeJSON(w, 409, map[string]any{"error": unk.Error(), "unknownHost": true, "addr": unk.Addr, "keyType": unk.KeyType, "fingerprint": unk.Fingerprint})
	case errors.As(err, &mis):
		writeJSON(w, 409, map[string]any{"error": mis.Error(), "hostKeyChanged": true, "addr": mis.Addr, "fingerprint": mis.Fingerprint, "known": mis.Known})
	default:
		writeJSON(w, 502, map[string]string{"error": err.Error()})
	}
}
