import { API_URL } from "@/lib/api";
import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Eye, EyeOff, Loader2, AlertCircle, CheckCircle2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import BrandMark from "./BrandMark";

export default function AuthModal({ isOpen, onClose, initialTab = "login" }) {
  const { toast } = useToast();
  const [tab, setTab] = useState(initialTab); // "login" | "register"
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // Form states
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Sync tab when initialTab or isOpen changes
  useEffect(() => {
    if (!isOpen) return;

    queueMicrotask(() => {
      setTab(initialTab);
      setError("");
      setSuccess("");
      setShowPassword(false);
    });
  }, [isOpen, initialTab]);

  const switchTab = (newTab) => {
    setTab(newTab);
    setError("");
    setSuccess("");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setSuccess("");
    setLoading(true);

    const apiUrl = API_URL;

    try {
      const normalizedEmail = email.trim().toLowerCase();
      if (tab === "login") {
        const res = await fetch(`${apiUrl}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: normalizedEmail, password }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.message || "Đăng nhập thất bại");
        }

        localStorage.setItem("token", data.token);
        localStorage.setItem("user", JSON.stringify(data.user));
        window.dispatchEvent(new Event("authChange"));

        setSuccess("Đăng nhập thành công");
        toast({
          title: "Đăng nhập thành công",
          description: `Chào mừng ${data.user?.name || "bạn"} quay trở lại StudyHub!`,
        });

        setTimeout(() => {
          onClose();
          if (data.user?.role === "admin") {
            window.location.href = "/admin";
          }
        }, 600);
      } else {
        if (password.length < 6) {
          throw new Error("Mật khẩu phải có ít nhất 6 ký tự");
        }
        const res = await fetch(`${apiUrl}/auth/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: name.trim(), email: normalizedEmail, password }),
        });

        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.message || "Đăng ký thất bại");
        }

        localStorage.setItem("token", data.token);
        localStorage.setItem("user", JSON.stringify(data.user));
        window.dispatchEvent(new Event("authChange"));

        setSuccess("Đăng ký tài khoản thành công");
        toast({
          title: "Đăng ký tài khoản thành công",
          description: "Chào mừng bạn gia nhập cộng đồng học tập StudyHub!",
        });

        setTimeout(() => {
          onClose();
        }, 800);
      }
    } catch (err) {
      setError(err.message);
      toast({
        variant: "destructive",
        title: tab === "login" ? "Đăng nhập thất bại" : "Đăng ký thất bại",
        description: err.message || "Đã xảy ra lỗi, vui lòng thử lại.",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = () => {
    const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
    if (!clientId) {
      setError("Chưa cấu hình VITE_GOOGLE_CLIENT_ID trong file .env");
      return;
    }

    if (!window.google?.accounts?.oauth2) {
      setError("Google SDK đang tải hoặc bị chặn bởi trình duyệt. Vui lòng tải lại trang.");
      return;
    }

    setError("");

    try {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: "email profile openid",
        callback: async (tokenResponse) => {
          if (tokenResponse && tokenResponse.access_token) {
            setLoading(true);
            setError("");
            try {
              // 1. Lấy thông tin user từ Google API
              const userInfoRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
                headers: { Authorization: `Bearer ${tokenResponse.access_token}` },
              });
              if (!userInfoRes.ok) {
                throw new Error("Không thể xác thực tài khoản Google");
              }

              // 2. Gửi Google access_token về backend StudyHub để xác thực an toàn
              const apiUrl = API_URL;
              const res = await fetch(`${apiUrl}/auth/google`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  accessToken: tokenResponse.access_token,
                }),
              });

              const data = await res.json();
              if (!res.ok) {
                throw new Error(data.message || "Đăng nhập Google thất bại");
              }

              localStorage.setItem("token", data.token);
              localStorage.setItem("user", JSON.stringify(data.user));
              window.dispatchEvent(new Event("authChange"));

              setSuccess("Đăng nhập Google thành công!");
              setTimeout(() => {
                onClose();
                if (data.user?.role === "admin") {
                  window.location.href = "/admin";
                } else {
                  window.location.href = "/";
                }
              }, 600);
            } catch (err) {
              setError(err.message || "Lỗi xử lý đăng nhập Google");
            } finally {
              setLoading(false);
            }
          }
        },
      });

      client.requestAccessToken();
    } catch (err) {
      setError("Không thể khởi tạo đăng nhập Google: " + err.message);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[420px] p-0 gap-0 overflow-hidden border-border bg-card text-foreground shadow-xl rounded-2xl">
        {/* Modal Top Header */}
        <div className="bg-muted p-6 pb-4 border-b border-border/80 ">
          <div className="mb-5"><BrandMark /></div>
          {/* Tab Switcher */}
          <div className="flex bg-card/70 p-1 rounded-lg mb-4">
            <button
              type="button"
              onClick={() => switchTab("login")}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all ${
                tab === "login"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-foreground hover:text-foreground "
              }`}
            >
              Đăng nhập
            </button>
            <button
              type="button"
              onClick={() => switchTab("register")}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all ${
                tab === "register"
                  ? "bg-card text-foreground shadow-sm"
                  : "text-foreground hover:text-foreground "
              }`}
            >
              Đăng ký
            </button>
          </div>

          <DialogHeader className="text-left space-y-0">
            <DialogTitle className="text-lg font-bold text-foreground">
              {tab === "login" ? "Đăng nhập" : "Đăng ký tài khoản"}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {tab === "login"
                ? "Đăng nhập vào tài khoản StudyHub của bạn."
                : "Tạo tài khoản StudyHub mới."}
            </DialogDescription>
          </DialogHeader>
        </div>

        {/* Modal Body */}
        <div className="p-6 pt-5 space-y-4">
          {/* Google Sign-In Button */}
          <Button
            type="button"
            variant="outline"
            onClick={handleGoogleLogin}
            className="w-full h-11 border-border bg-card hover:bg-muted flex items-center justify-center gap-3 font-medium text-foreground shadow-sm rounded-xl text-sm transition-colors"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
              />
            </svg>
            <span>Tiếp tục với Google</span>
          </Button>

          {/* Divider */}
          <div className="flex items-center gap-3">
            <div className="h-px flex-1 bg-border" />
            <span className="text-[11px] font-semibold tracking-wider uppercase text-muted-foreground">
              hoặc email
            </span>
            <div className="h-px flex-1 bg-border" />
          </div>

          {/* Alerts */}
          {error && (
            <div className="p-3 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-xl flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="p-3 text-xs text-primary bg-primary/10 border border-primary rounded-xl flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{success}</span>
            </div>
          )}

          {/* Form */}
          <form onSubmit={handleSubmit} className="space-y-3.5">
            {tab === "register" && (
              <div className="space-y-1.5 text-left">
                <Label htmlFor="auth-name" className="text-xs font-semibold text-foreground ">
                  Họ và tên
                </Label>
                <Input
                  id="auth-name"
                  type="text"
                  placeholder="Nguyễn Văn A"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  className="h-10 text-sm rounded-xl border-border bg-card text-foreground "
                />
              </div>
            )}

            <div className="space-y-1.5 text-left">
              <Label htmlFor="auth-email" className="text-xs font-semibold text-foreground ">
                Email
              </Label>
              <Input
                id="auth-email"
                type="email"
                placeholder="Nhập email của bạn"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="h-10 text-sm rounded-xl border-border bg-card text-foreground "
              />
            </div>

            <div className="space-y-1.5 text-left">
              <div className="flex items-center justify-between">
                <Label htmlFor="auth-password" className="text-xs font-semibold text-foreground ">
                  Mật khẩu
                </Label>
                {tab === "register" && (
                  <span className="text-[11px] text-muted-foreground">Tối thiểu 6 ký tự</span>
                )}
              </div>
              <div className="relative">
                <Input
                  id="auth-password"
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••••"
                  minLength={tab === "register" ? 6 : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="h-10 text-sm rounded-xl border-border bg-card text-foreground pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground focus:outline-none"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="w-full h-10 mt-2 font-semibold text-sm rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 shadow-md transition-all"
            >
              {loading ? (
                <span className="flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Đang xử lý...
                </span>
              ) : tab === "login" ? (
                "Đăng nhập"
              ) : (
                "Tạo tài khoản"
              )}
            </Button>
          </form>

          {/* Footer note */}
          <div className="text-center pt-2 text-xs text-muted-foreground ">
            {tab === "login" ? (
              <p>
                Chưa có tài khoản?{" "}
                <button
                  type="button"
                  onClick={() => switchTab("register")}
                  className="text-primary font-semibold hover:underline"
                >
                  Đăng ký ngay
                </button>
              </p>
            ) : (
              <p>
                Đã có tài khoản?{" "}
                <button
                  type="button"
                  onClick={() => switchTab("login")}
                  className="text-primary font-semibold hover:underline"
                >
                  Đăng nhập
                </button>
              </p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
