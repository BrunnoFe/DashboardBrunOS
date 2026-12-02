package terminal

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"brunos/internal/sshknown"
)

// Register liga as rotas /api/terminal/*. wrap aplica autenticação e CSRF.
//
// Transporte sem WebSocket: a saída chega por Server-Sent Events (como as estatísticas) e as
// teclas vão por POST. Na rede local a latência é imperceptível e não precisa de biblioteca extra.
func (m *Manager) Register(mux *http.ServeMux, wrap func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/terminal/sessions", wrap(m.hList))
	mux.HandleFunc("POST /api/terminal/open", wrap(m.hOpen))
	mux.HandleFunc("GET /api/terminal/stream", wrap(m.hStream))
	mux.HandleFunc("POST /api/terminal/input", wrap(m.hInput))
	mux.HandleFunc("POST /api/terminal/resize", wrap(m.hResize))
	mux.HandleFunc("POST /api/terminal/close", wrap(m.hClose))
	mux.HandleFunc("POST /api/terminal/forget", wrap(m.hForget))
	mux.HandleFunc("POST /api/terminal/busy", wrap(m.hBusy))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func decode(r *http.Request, v any, limit int64) error {
	return json.NewDecoder(io.LimitReader(r.Body, limit)).Decode(v)
}

func writeErr(w http.ResponseWriter, err error) {
	var unk *UnknownHostError
	var mis *HostKeyMismatchError
	switch {
	case errors.As(err, &unk):
		writeJSON(w, 409, map[string]any{"error": unk.Error(), "unknownHost": true, "addr": unk.Addr, "keyType": unk.KeyType, "fingerprint": unk.Fingerprint})
	case errors.As(err, &mis):
		writeJSON(w, 409, map[string]any{"error": mis.Error(), "hostKeyChanged": true, "addr": mis.Addr, "keyType": mis.KeyType, "fingerprint": mis.Fingerprint, "known": mis.Known})
	case errors.Is(err, ErrNoSession):
		writeJSON(w, 404, map[string]string{"error": err.Error()})
	case errors.Is(err, ErrBadRequest), errors.Is(err, ErrBadKey):
		writeJSON(w, 400, map[string]string{"error": err.Error()})
	case errors.Is(err, ErrKeyLocked):
		writeJSON(w, 403, map[string]any{"error": err.Error(), "keyLocked": true})
	case errors.Is(err, ErrNoKey):
		writeJSON(w, 400, map[string]any{"error": err.Error(), "noKey": true})
	case errors.Is(err, ErrAuth):
		// 403 e não 401: 401 faria a interface achar que a sessão do BrunOS expirou
		writeJSON(w, 403, map[string]string{"error": err.Error(), "sshAuth": "1"})
	case errors.Is(err, ErrTooMany), errors.Is(err, ErrRateLimited):
		writeJSON(w, 429, map[string]string{"error": err.Error()})
	default:
		writeJSON(w, 502, map[string]string{"error": err.Error()})
	}
}

// owner: a Sessão do BrunOS de quem pede ("" nos testes sem OwnerOf).
func (m *Manager) owner(r *http.Request) string {
	if m.OwnerOf == nil {
		return ""
	}
	return m.OwnerOf(r)
}

func (m *Manager) hList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, m.ListFor(m.owner(r)))
}

func (m *Manager) hOpen(w http.ResponseWriter, r *http.Request) {
	var req OpenRequest
	if err := decode(r, &req, 64<<10); err != nil {
		writeErr(w, ErrBadRequest)
		return
	}
	if m.OwnerOf != nil {
		req.Owner = m.OwnerOf(r)
	}
	if req.UseKey {
		if m.KeyFor == nil {
			writeErr(w, ErrNoKey)
			return
		}
		signer, err := m.KeyFor(r)
		if err != nil {
			writeErr(w, err)
			return
		}
		req.Signer = signer
	}
	s, err := m.Open(req)
	req.Password, req.Passphrase, req.Key, req.Signer = "", "", "", nil
	if err != nil {
		slog.Info("terminal: conexão recusada", "destino", req.Host, "usuario", req.User, "erro", err)
		writeErr(w, err)
		return
	}
	slog.Info("terminal: sessão aberta", "destino", s.Addr, "usuario", s.User)
	writeJSON(w, 200, map[string]any{"id": s.ID, "addr": s.Addr, "user": s.User})
}

func (m *Manager) hStream(w http.ResponseWriter, r *http.Request) {
	s, err := m.GetFor(r.URL.Query().Get("id"), m.owner(r))
	if err != nil {
		writeErr(w, err)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, 500, map[string]string{"error": "stream indisponível"})
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	gen, hist, detach := s.Attach(r.URL.Query().Get("replay") == "1")
	defer detach()
	fmt.Fprint(w, "retry: 2000\nevent: ready\ndata: {}\n\n")
	if len(hist) > 0 {
		fmt.Fprintf(w, "data: %s\n\n", base64.StdEncoding.EncodeToString(hist))
	}
	flusher.Flush()
	keep := time.NewTicker(20 * time.Second)
	defer keep.Stop()
	lockCheck := time.NewTicker(2 * time.Second)
	defer lockCheck.Stop()
	rc := http.NewResponseController(w)
	for {
		// próximo envio em no máximo 20 s (ping): quem parou de ler é desligado em vez de prender a conexão
		_ = rc.SetWriteDeadline(time.Now().Add(30 * time.Second))
		select {
		case <-r.Context().Done():
			return
		case <-keep.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
			continue
		case <-lockCheck.C:
			// Bloqueio com senha: para de mostrar a tela (a Aba continua viva no servidor)
			if m.Locked != nil && m.Locked(r) {
				fmt.Fprint(w, "event: locked\ndata: {}\n\n")
				flusher.Flush()
				return
			}
			continue
		case <-s.Notify():
		}
		out, done, msg, stale := s.Next(gen)
		if stale {
			fmt.Fprint(w, "event: replaced\ndata: {}\n\n")
			flusher.Flush()
			return
		}
		if len(out) > 0 {
			fmt.Fprintf(w, "data: %s\n\n", base64.StdEncoding.EncodeToString(out))
			flusher.Flush()
			s.signal() // confere de novo: pode ter chegado mais saída ou o fim da sessão
		}
		if done {
			b, _ := json.Marshal(map[string]string{"message": msg})
			fmt.Fprintf(w, "event: exit\ndata: %s\n\n", b)
			flusher.Flush()
			m.Close(s.ID)
			return
		}
	}
}

func (m *Manager) hInput(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID   string `json:"id"`
		Data string `json:"data"`
	}
	if err := decode(r, &body, 256<<10); err != nil {
		writeErr(w, ErrBadRequest)
		return
	}
	s, err := m.GetFor(body.ID, m.owner(r))
	if err != nil {
		writeErr(w, err)
		return
	}
	if err := s.Write(body.Data); err != nil {
		writeErr(w, ErrNoSession)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (m *Manager) hResize(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID   string `json:"id"`
		Cols int    `json:"cols"`
		Rows int    `json:"rows"`
	}
	if err := decode(r, &body, 4<<10); err != nil {
		writeErr(w, ErrBadRequest)
		return
	}
	s, err := m.GetFor(body.ID, m.owner(r))
	if err != nil {
		writeErr(w, err)
		return
	}
	_ = s.Resize(body.Cols, body.Rows)
	w.WriteHeader(http.StatusNoContent)
}

func (m *Manager) hClose(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	if err := decode(r, &body, 4<<10); err != nil {
		writeErr(w, ErrBadRequest)
		return
	}
	if _, err := m.GetFor(body.ID, m.owner(r)); err != nil {
		writeErr(w, err)
		return
	}
	m.Close(body.ID)
	w.WriteHeader(http.StatusNoContent)
}

// hBusy: "ainda tem algo rodando nesta Aba?" (antes de fechar com o "×").
func (m *Manager) hBusy(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	if err := decode(r, &body, 4<<10); err != nil {
		writeErr(w, ErrBadRequest)
		return
	}
	if _, err := m.GetFor(body.ID, m.owner(r)); err != nil {
		writeErr(w, err)
		return
	}
	b, err := m.CheckBusy(body.ID)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, 200, b)
}

func (m *Manager) hForget(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Host string `json:"host"`
		Port int    `json:"port"`
		Auto bool   `json:"auto"` // a chave do Endereço automático (0.40.0)
	}
	if err := decode(r, &body, 4<<10); err != nil || (!body.Auto && !HostRe.MatchString(body.Host)) {
		writeErr(w, ErrBadRequest)
		return
	}
	if body.Auto {
		body.Host = sshknown.AutoName
	}
	if err := m.Forget(body.Host, body.Port); err != nil {
		writeJSON(w, 500, map[string]string{"error": "não deu para apagar a chave guardada"})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
