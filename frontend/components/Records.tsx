"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./Records.module.css";
type Row = Record<string, any>;
function badge(value: string) {
  return `${styles.badge} ${styles[value?.toLowerCase()] || ""}`;
}

async function request(path: string, method = "GET", body?: unknown) {
  const r = await fetch("/api/backend/" + path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.message || data.error || "Yêu cầu thất bại.");
  return data;
}
function label(s: string) {
  return (
    (
      {
        OPEN: "Mở",
        ACKNOWLEDGED: "Đã xác nhận",
        RESOLVED: "Đã xử lý",
        INFO: "Thông tin",
        WARNING: "Cảnh báo",
        CRITICAL: "Nghiêm trọng",
      } as Record<string, string>
    )[s] || s
  );
}
function incidentTitle(row: Row) {
  const title = String(row.title || "");
  if (!title.includes("�") && !title.includes("?")) return title;
  const room = row.room_code || "phòng học";
  const titles: Record<string, string> = {
    HIGH_TEMPERATURE: `Nhiệt độ phòng ${room} cao`,
    HIGH_HUMIDITY: `Độ ẩm phòng ${room} cao`,
    HIGH_CO2: `Nồng độ CO₂ phòng ${room} cao`,
    ENERGY_WASTE: `Lãng phí điện tại phòng ${room}`,
    AFTER_HOURS_DOOR: `Cửa phòng ${room} mở ngoài giờ`,
    DEVICE_OFFLINE: `Thiết bị tại phòng ${room} mất kết nối`,
    COMMAND_FAILURE: `Lỗi lệnh thiết bị tại phòng ${room}`,
    INVALID_PAYLOAD: `Dữ liệu gửi lên không hợp lệ tại phòng ${room}`,
    SENSOR_ANOMALY: `Cảm biến tại phòng ${room} có dữ liệu bất thường`,
  };
  return titles[row.type] || `Sự cố tại phòng ${room}`;
}

export default function Records() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [rows, setRows] = useState<Row[]>([]),
    [rooms, setRooms] = useState<Row[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<Row | null>(null);
  const [room, setRoom] = useState(""),
    [status, setStatus] = useState(""),
    [severity, setSeverity] = useState(""),
    [assigned, setAssigned] = useState(""),
    [message, setMessage] = useState(""),
    [notifications, setNotifications] = useState<Row[]>([]);
  const load = useCallback(async () => {
    try {
      setError("");
      const params = new URLSearchParams(
        Object.entries({
          room,
          status,
          severity,
          assigned_to: assigned,
        }).filter(([, v]) => !!v) as [string, string][],
      );
      const [items, roomItems, unread] = await Promise.all([
        request("incidents" + (params.size ? "?" + params.toString() : "")),
        request("rooms"),
        request("notifications"),
      ]);
      setRows(items);
      setRooms(roomItems);
      setNotifications(unread);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [room, status, severity, assigned]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 10000);
    return () => clearInterval(timer);
  }, [load]);
  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
      setMessage("Đã lưu thay đổi.");
      await load();
      if (selected?.id) {
        const fresh = await request(`incidents/${selected.id}`);
        setSelected(fresh);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!selected) return;
    const dialog = dialogRef.current;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    dialog?.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      dialog?.close();
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, [selected?.id]);
  const counts = useMemo(
    () => ({
      open: rows.filter((r) => r.status === "OPEN").length,
      critical: rows.filter(
        (r) => r.severity === "CRITICAL" && r.status !== "RESOLVED",
      ).length,
    }),
    [rows],
  );
  return (
    <div className={styles.page}>
      <div className={styles.heading}>
        <div>
          <div className="eyebrow">
            THEO DÕI PHÒNG HỌC
          </div>
          <h1>Quản lý sự cố</h1>
          <p>
            Theo dõi, xác nhận, phân công và xử lý sự cố theo vòng đời.
          </p>
        </div>
        <button className={styles.button} onClick={() => void load()}>
          Làm mới
        </button>
      </div>
      {error && !selected && (
        <div role="alert" className={`${styles.notice} ${styles.error}`}>
          {error}
        </div>
      )}
      {message && !selected && (
        <div role="status" className={`${styles.notice} ${styles.success}`}>
          {message}
        </div>
      )}
      <div className={styles.stats}>
        {[
              ["Đang mở", counts.open],
              ["Nghiêm trọng", counts.critical],
              ["Tổng sự cố", rows.length],
        ].map(([k, v]) => (
          <div key={String(k)} className={styles.stat}>
            <small>{k}</small>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      {notifications.some((n) => !n.read_at) && (
        <div className={styles.notifications}>
          Thông báo mới: {notifications.filter((n) => !n.read_at).length}
          <div className={styles.notificationList}>
            {notifications
              .filter((n) => !n.read_at)
              .slice(0, 3)
              .map((n) => (
                <div key={n.id} className={styles.notificationRow}>
                  <span>
                    {n.title} · {n.body}
                  </span>
                  <button
                    className={`${styles.button} ${styles.small}`}
                    onClick={() =>
                      void act(() =>
                        request(`notifications/${n.id}/read`, "PATCH", {}),
                      )
                    }
                    disabled={busy}
                  >
                    Đánh dấu đã đọc
                  </button>
                </div>
              ))}
          </div>
        </div>
      )}
      <section className={styles.card}>
        <div className={styles.filters}>
          <select
            aria-label="Lọc phòng"
            className={styles.field}
            value={room}
            onChange={(e) => setRoom(e.target.value)}
          >
            <option value="">Tất cả phòng</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.code}>
                {r.code}
              </option>
            ))}
          </select>
          <select
            aria-label="Mức độ"
            className={styles.field}
            value={severity}
            onChange={(e) => setSeverity(e.target.value)}
          >
            <option value="">Mọi mức độ</option>
            {["INFO", "WARNING", "CRITICAL"].map((x) => (
              <option key={x} value={x}>
                {label(x)}
              </option>
            ))}
          </select>
          <select
            aria-label="Trạng thái"
            className={styles.field}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">Mọi trạng thái</option>
            {["OPEN", "ACKNOWLEDGED", "RESOLVED"].map((x) => (
              <option key={x} value={x}>
                {label(x)}
              </option>
            ))}
          </select>
          <input
            aria-label="Lọc người phụ trách"
            className={styles.field}
            placeholder="Người phụ trách"
            value={assigned}
            onChange={(e) => setAssigned(e.target.value)}
          />
        </div>
        {!rows.length ? (
          <div className="empty">Chưa có dữ liệu phù hợp.</div>
        ) : (
          rows.map((row) => (
            <article key={row.id} className={styles.row}>
              <div className={styles.rowContent}>
                <strong>
                  {incidentTitle(row)}
                </strong>
                <div className={styles.meta}>
                  {row.room_code || "—"} · {row.device_code || "Toàn phòng"} ·{" "}
                  {new Date(row.last_seen).toLocaleString(
                    "vi-VN",
                  )}
                </div>
                <div className={styles.meta}>
                  {`${row.type} · ${row.count} lần · ${row.assigned_to || "Chưa phân công"}`}
                </div>
              </div>
              <div className={styles.badges}>
                <span className={badge(row.severity)}>
                  {label(row.severity)}
                </span>
                <span className={badge(row.status)}>{label(row.status)}</span>
              </div>
              <button
                className={`${styles.button} ${styles.small}`}
                onClick={() =>
                  void request(`incidents/${row.id}`)
                    .then(setSelected)
                    .catch((e) => setError(e.message))
                }
                aria-label={`Chi tiết ${incidentTitle(row)}`}
              >
                Chi tiết
              </button>
            </article>
          ))
        )}
      </section>
      {selected && (
        <dialog
          ref={dialogRef}
          aria-labelledby="record-detail-title"
          className={styles.dialog}
          onCancel={() => setSelected(null)}
        >
          <section>
            <div className={styles.dialogHeading}>
              <h2 id="record-detail-title">
                {incidentTitle(selected)}
              </h2>
              <button
                className={styles.button}
                onClick={() => setSelected(null)}
              >
                Đóng
              </button>
            </div>
            {error && (
              <div role="alert" className={`${styles.notice} ${styles.error}`}>
                {error}
              </div>
            )}
            {message && (
              <div role="status" className={`${styles.notice} ${styles.success}`}>
                {message}
              </div>
            )}
            <pre className={styles.details}>
              {JSON.stringify(selected, null, 2)}
            </pre>
              <div className={styles.actions}>
                <input
                  aria-label="Người phụ trách"
                  placeholder="Email / tên người phụ trách"
                  defaultValue={selected.assigned_to || ""}
                  className={styles.field}
                  id="incident-owner"
                />
                <button
                  className={styles.button}
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      const assigned_to = (
                        document.getElementById(
                          "incident-owner",
                        ) as HTMLInputElement
                      ).value;
                      await request(`incidents/${selected.id}`, "PATCH", {
                        assigned_to,
                      });
                    })
                  }
                >
                  Phân công
                </button>
                {selected.status === "OPEN" && (
                  <button
                    className={styles.button}
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        request(`incidents/${selected.id}`, "PATCH", {
                          status: "ACKNOWLEDGED",
                        }),
                      )
                    }
                  >
                    Xác nhận
                  </button>
                )}
                {selected.status !== "RESOLVED" && (
                  <button
                    className={`${styles.button} ${styles.primary}`}
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        request(`incidents/${selected.id}`, "PATCH", {
                          status: "RESOLVED",
                        }),
                      )
                    }
                  >
                    Đánh dấu đã xử lý
                  </button>
                )}
              </div>
          </section>
        </dialog>
      )}
    </div>
  );
}