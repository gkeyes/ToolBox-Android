import { useState } from "react";
import { Eye, EyeOff, Globe, KeyRound, Lock, User } from "lucide-react";
import { login } from "@/stores/authStore.js";
import { SERVER_URL } from "@/toolbox/server.mjs";

const LOCKED_SERVER_URL = SERVER_URL || "https://miniflux.xiaochen.win";

export default function LoginView() {
  const [authType, setAuthType] = useState("token");
  const [token, setToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  const canSubmit = !submitting && (
    authType === "token"
      ? token.trim().length > 0
      : username.trim().length > 0 && password.length > 0
  );

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setErrorMessage("");
    try {
      await login(
        LOCKED_SERVER_URL,
        authType === "basic" ? username.trim() : "",
        authType === "basic" ? password : "",
        authType === "token" ? token.trim() : "",
      );
    } catch (err) {
      setErrorMessage(err?.message || "登录失败，请检查凭据和网络后重试。");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="loginWrap">
      <form className="loginCard" onSubmit={handleSubmit} noValidate>
        <div className="loginBrand">
          <div className="sbLogo" aria-hidden="true">N</div>
          <h1>NextFlux</h1>
          <p>登录 Miniflux 继续阅读</p>
        </div>

        <div className="v2Seg" role="tablist" aria-label="登录方式">
          <button
            type="button"
            role="tab"
            aria-selected={authType === "token"}
            className={authType === "token" ? "on" : undefined}
            onClick={() => { setAuthType("token"); setErrorMessage(""); }}
            disabled={submitting}
          >
            API Token
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={authType === "basic"}
            className={authType === "basic" ? "on" : undefined}
            onClick={() => { setAuthType("basic"); setErrorMessage(""); }}
            disabled={submitting}
          >
            用户名和密码
          </button>
        </div>

        <div className="v2Group">
          <div className="v2Field">
            <label htmlFor="nf-login-server" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Globe size={13} />
              <span>服务器地址（已绑定）</span>
            </label>
            <input
              id="nf-login-server"
              type="url"
              value={LOCKED_SERVER_URL}
              readOnly
              aria-readonly="true"
              title={LOCKED_SERVER_URL}
              dir="ltr"
              style={{ cursor: "default" }}
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>

          {authType === "token" ? (
            <div className="v2Field">
              <label htmlFor="nf-login-token" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <KeyRound size={13} />
                <span>API Token</span>
              </label>
              <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                <input
                  id="nf-login-token"
                  type={showSecret ? "text" : "password"}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="输入 Miniflux API Token"
                  value={token}
                  onChange={(e) => { setToken(e.target.value); if (errorMessage) setErrorMessage(""); }}
                  disabled={submitting}
                  style={{ paddingRight: 48 }}
                />
                <button
                  type="button"
                  aria-label={showSecret ? "隐藏 Token" : "显示 Token"}
                  onClick={() => setShowSecret((v) => !v)}
                  style={{
                    position: "absolute",
                    right: -4,
                    width: 48,
                    height: 48,
                    border: 0,
                    borderRadius: 999,
                    background: "transparent",
                    color: "var(--muted)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {showSecret ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="v2Field">
                <label htmlFor="nf-login-username" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <User size={13} />
                  <span>用户名</span>
                </label>
                <input
                  id="nf-login-username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="输入 Miniflux 用户名"
                  value={username}
                  onChange={(e) => { setUsername(e.target.value); if (errorMessage) setErrorMessage(""); }}
                  disabled={submitting}
                />
              </div>
              <div className="v2Field">
                <label htmlFor="nf-login-password" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Lock size={13} />
                  <span>密码</span>
                </label>
                <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                  <input
                    id="nf-login-password"
                    type={showSecret ? "text" : "password"}
                    autoComplete="current-password"
                    placeholder="输入登录密码"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); if (errorMessage) setErrorMessage(""); }}
                    disabled={submitting}
                    style={{ paddingRight: 48 }}
                  />
                  <button
                    type="button"
                    aria-label={showSecret ? "隐藏密码" : "显示密码"}
                    onClick={() => setShowSecret((v) => !v)}
                    style={{
                      position: "absolute",
                      right: -4,
                      width: 48,
                      height: 48,
                      border: 0,
                      borderRadius: 999,
                      background: "transparent",
                      color: "var(--muted)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {showSecret ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        {errorMessage && (
          <div
            role="alert"
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              background: "color-mix(in srgb, var(--danger) 12%, transparent)",
              color: "var(--danger)",
              fontSize: 13,
              lineHeight: 1.45,
            }}
          >
            {errorMessage}
          </div>
        )}

        <button
          type="submit"
          className="v2PrimaryBtn"
          disabled={!canSubmit}
          style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8 }}
        >
          {submitting && (
            <span
              className="v2-spin sm"
              aria-hidden="true"
              style={{ borderColor: "rgb(255 255 255 / 0.35)", borderTopColor: "#fff" }}
            />
          )}
          <span>{submitting ? "登录中…" : "登录"}</span>
        </button>
      </form>
    </main>
  );
}
