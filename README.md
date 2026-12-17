# Tank Trouble Online — Đấu Xe Tăng Mê Cung (Server-Authoritative)

Bản làm lại **Tank Trouble** chơi online qua web với bạn bè ở xa, thiết kế theo kiến trúc **100% Backend-Authoritative** chống gian lận.

## Cơ chế chống gian lận phía Backend
- **Toàn bộ vật lý & luật chơi chạy trên Server (60Hz):** Di chuyển xe tăng, tốc độ xoay, đạn nảy tường (CCD), giới hạn 5 viên đạn, cooldown, tính sát thương, tính điểm, AI bot Laika đều nằm ở `server/`.
- **Client chỉ là màn hình hiển thị + gửi nút bấm:** Client chỉ được phép gửi 5 cờ boolean `{ u, d, l, r, f }`. Mọi trường giả mạo (`x`, `y`, `speed`, `weapon`, `score`...) đều bị lọc bỏ hoàn toàn.
- **Chống bắn xuyên tường (Muzzle Raycast):** Server kiểm tra đường từ tâm xe đến đầu nòng trước khi tạo đạn — ép sát nòng vào tường bắn sẽ bật ngược lại ngay thay vì xuyên tường.
- **Server-Side Fog of War cho Mìn tàng hình:** Khi mìn kích hoạt tàng hình, server **không gửi tọa độ mìn** trong gói WebSocket của đối thủ — mở DevTools xem Network cũng không soi được vị trí mìn!
- **Bảo vệ phòng & chống spam:** Rate limiter từng kết nối, giới hạn kích thước payload WebSocket (`2KB`), xác thực quyền chủ phòng và phiên reconnect bằng token ngẫu nhiên `crypto.randomBytes`.

## Chạy thử trên máy cục bộ

```bash
npm install
npm start
```

Mở trình duyệt tại: `http://localhost:3000`

Chạy bộ kiểm thử tự động (vật lý, chống gian lận, Fog-of-War, WebSocket 2 người chơi):

```bash
npm test
```

## Cách Deploy lên Web miễn phí để chơi với bạn bè

### Cách 1: Render.com (Miễn phí, dễ nhất — có sẵn `render.yaml`)
1. Đẩy thư mục dự án lên GitHub.
2. Vào [render.com](https://render.com) → **New +** → **Blueprint** (hoặc **Web Service**) → chọn repo GitHub của bạn.
3. Render tự đọc `render.yaml` (`npm ci --omit=dev` & `npm start`, health check `/health`).
4. Sau ~1 phút bạn có link `https://<ten-app>.onrender.com` — gửi link mời phòng `?room=XXXX` cho bạn bè bấm vào là chơi ngay!

### Cách 2: Railway / Fly.io / Koyeb / VPS (Có sẵn `Dockerfile`)
- **Railway:** Kết nối repo GitHub → tự động nhận `Dockerfile` hoặc `package.json`, tự hỗ trợ WebSocket WSS.
- **Fly.io:** Chạy `fly launch` rồi `fly deploy` ngay trong thư mục dự án.
- **VPS / Docker:**
  ```bash
  docker build -t tank-trouble-online .
  docker run -d -p 3000:3000 --name tank-trouble tank-trouble-online
  ```

### Cách 3: Mở chơi ngay từ máy cá nhân (không cần đẩy GitHub)
Nếu chỉ muốn chơi nhanh tối nay với bạn bè, chạy `npm start` rồi mở tunnel miễn phí bằng Cloudflare Tunnel:
```bash
cloudflared tunnel --url http://localhost:3000
```
Cloudflare sẽ cấp ngay một link `https://...trycloudflare.com` (hỗ trợ sẵn WebSocket) để gửi cho bạn bè!

## Điều khiển
- **Di chuyển:** `W A S D` hoặc phím mũi tên `↑ ↓ ← →`
- **Bắn / Kích nổ Bom chùm:** `Space`, `M`, hoặc `Enter`
- **Điện thoại:** Tự động hiện phím cảm ứng (hoặc bấm nút 🎮 trên thanh công cụ)
