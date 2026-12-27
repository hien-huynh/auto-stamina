const { sleep } = require("../core/gameClient");

const NOEL_PAY_API_BASE = "https://nro.legalistech.xyz/pay/api";
const NOEL_STATUS_PREFIX = "noel_event_status_";

const NOEL_KNOWN_ITEMS = {
    kc: "KC",
    gold: "Vàng",
    sp: "Thể lực",
    ryo: "Ryo",
    "item-10050": "Huân Chương",
    "item-10230": "Tem",
    "item-10220": "Búp bê",
    "item-10190": "Tất Giáng Sinh",
    "item-20670": "Hồn Chiyo",
    "item-10210": "Kẹo",
    "item-40010": "Thẻ Càn Quét",
    "item-60030": "Xương Thú Lớn",
    "equip-30104": "Thâm ý nhẫn thuật",
    "item-814": "Khung Phú Hộ"
};

function getNoelItemKey(item) {
    const t = Number(item && item.type) || 0;
    const id = Number(item && item.item_id) || 0;
    if (t === 4) return "kc";
    if (t === 3) return "gold";
    if (t === 5) return "sp";
    if (t === 99) return "ryo";
    if (t === 2) return `equip-${id}`;
    return `item-${id}`;
}

function formatNoelItemLabel(item, configs = null) {
    if (!item || typeof item !== "object") return "";
    const key = getNoelItemKey(item);
    const amt = Number(item.amount) || 0;
    let name = NOEL_KNOWN_ITEMS[key];
    if (!name && configs) {
        const id = Number(item.item_id) || 0;
        if (Number(item.type) === 2 && configs.equipMap && configs.equipMap[id]) {
            name = configs.equipMap[id].name;
        } else if (configs.itemMap && configs.itemMap[id]) {
            name = configs.itemMap[id].name;
        }
    }
    if (!name) name = `#${item.item_id || key}`;
    return amt > 0 ? `${amt.toLocaleString("vi-VN")} ${name}` : name;
}

function aggregateNoelItems(items, configs = null) {
    const map = new Map();
    for (const it of (Array.isArray(items) ? items : [])) {
        if (!it) continue;
        const key = getNoelItemKey(it);
        const cur = map.get(key);
        if (cur) cur.amount += Number(it.amount) || 0;
        else map.set(key, { ...it, amount: Number(it.amount) || 0 });
    }
    return Array.from(map.values()).map((it) => formatNoelItemLabel(it, configs)).filter(Boolean);
}

function pickNoelCharacter(players, playerState = null, serverId = 0) {
    const list = Array.isArray(players) ? players.filter(Boolean) : [];
    if (list.length === 0) return null;

    const exactPid = Number(
        (playerState && playerState.rawAttr && (playerState.rawAttr.player_id || playerState.rawAttr.id)) || 0
    );
    if (exactPid > 0) {
        const byId = list.find((p) => Number(p.id) === exactPid);
        if (byId) return byId;
    }

    const sid = Number(serverId) || 0;
    if (sid > 0) {
        const rx = new RegExp(`(?:^|\\b|s|sv|server\\s*)0*${sid}(?:\\b|$)`, "i");
        const byServer = list.find((p) => rx.test(String(p.server || "")));
        if (byServer) return byServer;
    }

    const sorted = list.slice().sort((a, b) => (Number(b.lv) || 0) - (Number(a.lv) || 0));
    return sorted[0];
}

function parseNoelOptions(rawStr = "") {
    const valid = new Set(["daily_all", "checkin", "share", "pass", "spin1", "spin10", "fund", "sync"]);
    let action = "daily_all";
    for (const part of String(rawStr || "").split(",")) {
        const [k, v] = part.split("=").map((s) => String(s || "").trim().toLowerCase());
        if (k === "action" && valid.has(v)) action = v;
    }
    if (valid.has(String(rawStr || "").trim().toLowerCase())) {
        action = String(rawStr).trim().toLowerCase();
    }
    return { action };
}

function buildNoelStatusSnapshot(info, selectedChar, lastRewards = []) {
    const chk = (info && info.checkin) || {};
    const free = (info && info.free) || {};
    const fund = (info && info.fund) || {};
    return {
        enabled: Boolean(info && info.enabled),
        running: Boolean(info && info.running),
        name: String((info && info.name) || "Giáng Sinh Diệu Kỳ"),
        player_id: selectedChar ? Number(selectedChar.id) : null,
        player_name: selectedChar ? String(selectedChar.name || "") : "",
        player_server: selectedChar ? String(selectedChar.server || "") : "",
        paid: Number(info && info.paid) || 0,
        spins_left: Number(info && info.spins_left) || 0,
        spins_used: Number(info && info.spins_used) || 0,
        checkin_done: Boolean(free.checkin && free.checkin.done),
        share_done: Boolean(free.share && free.share.done),
        pass_count: Number(chk.count) || 0,
        pass_total: Array.isArray(chk.gifts) ? chk.gifts.length : 14,
        pass_today_done: Boolean(chk.today_done),
        pass_next_need: Number(chk.next_need) || 0,
        fund_can: Boolean(fund.can),
        fund_claimable: Number(fund.claimable) || 0,
        fund_claimed: Number(fund.claimed) || 0,
        last_rewards: Array.isArray(lastRewards) ? lastRewards.slice(0, 12) : [],
        updated_at: new Date().toISOString()
    };
}

function createNoelPayClient(fetchFn = fetch) {
    let token = "";

    async function callApi(cmd, body = {}) {
        const headers = {
            "Content-Type": "application/json",
            "X-Lang": "vi"
        };
        if (token) headers["X-Pay-Token"] = token;

        const res = await fetchFn(`${NOEL_PAY_API_BASE}/${cmd}`, {
            method: "POST",
            headers,
            body: JSON.stringify(body)
        });
        const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        if (!res.ok || (data && data.error)) {
            throw new Error((data && data.error) || `Noel API ${cmd} HTTP ${res.status}`);
        }
        return data;
    }

    async function login(username, password) {
        const out = await callApi("login", { account: username, password });
        if (!out || !out.token) {
            throw new Error("Đăng nhập web sự kiện Noel không trả về token.");
        }
        token = String(out.token);
        return out;
    }

    async function logout() {
        if (!token) return;
        try {
            await callApi("logout", {});
        } catch (_e) {}
        token = "";
    }

    return { callApi, login, logout };
}

/**
 * Thực thi tác vụ sự kiện web Noel (https://nro.legalistech.xyz/web-event/noel):
 * - daily_all: Điểm danh +1 lượt + Chia sẻ FB +1 lượt (không cần chia sẻ thật) + Điểm danh PASS WEB 14 ngày
 * - checkin / share / pass / spin1 / spin10 / fund / sync
 */
async function runNoelEventTask({
    account,
    configs = null,
    playerState = null,
    action = "daily_all",
    fetchFn = fetch
}) {
    const act = String(action || "daily_all").trim().toLowerCase();
    const user = String((account && account.game_user) || "").trim();
    const pass = String((account && account.game_pass) || "");
    const serverId = Number(account && account.server_id) || 0;

    if (!user || !pass) {
        return {
            ok: false,
            skipped: true,
            snapshot: null,
            notes: [],
            note: "",
            summary: "Sự kiện Noel: Thiếu tài khoản/mật khẩu game"
        };
    }

    console.log(`\n[NOEL-WEB] Đang đăng nhập sự kiện web Noel (action=${act}) cho [${account.label || user}]...`);
    const payClient = createNoelPayClient(fetchFn);
    const notes = [];
    const lastRewards = [];

    try {
        await payClient.login(user, pass);
        let info = await payClient.callApi("xmas_info", {});

        if (!info || !info.enabled || !info.running) {
            console.log("[NOEL-WEB] Sự kiện Noel hiện đã kết thúc hoặc đang tắt -> Bỏ qua.");
            const snap = buildNoelStatusSnapshot(info || {}, null, []);
            return {
                ok: true,
                skipped: true,
                snapshot: snap,
                notes: [],
                note: "",
                summary: "Sự kiện Noel: Đã kết thúc / không hoạt động"
            };
        }

        const selectedChar = pickNoelCharacter(info.players, playerState, serverId);
        const playerId = selectedChar ? Number(selectedChar.id) : undefined;
        console.log(
            `[NOEL-WEB] Nhân vật: ${selectedChar ? `${selectedChar.name} (${selectedChar.server}, Lv.${selectedChar.lv}, ID=${playerId})` : "chưa có"}` +
            ` | Lượt quay: ${info.spins_left} | PASS: ${info.checkin ? `${info.checkin.count}/${(info.checkin.gifts || []).length}` : "?"}`
        );

        const wantCheckin = act === "daily_all" || act === "checkin";
        const wantShare = act === "daily_all" || act === "share";
        const wantPass = act === "daily_all" || act === "pass";
        const wantFund = act === "fund";
        const wantSpin = act === "spin1" || act === "spin10";

        // 1. Điểm danh +1 lượt miễn phí (xmas_free: checkin)
        if (wantCheckin) {
            const chkFree = info.free && info.free.checkin;
            if (!chkFree) {
                console.log("[NOEL-WEB] Mục Điểm danh +1 lượt không khả dụng.");
            } else if (chkFree.done) {
                console.log("[NOEL-WEB] Điểm danh Noel (+1 lượt): Hôm nay đã nhận rồi -> Bỏ qua.");
            } else {
                const res = await payClient.callApi("xmas_free", { kind: "checkin" });
                notes.push(`Điểm danh +${res.added || 1} lượt`);
                console.log(`[NOEL-WEB] Điểm danh thành công: +${res.added || 1} lượt (còn ${res.spins_left} lượt)!`);
                await sleep(300);
            }
        }

        // 2. Chia sẻ Facebook +1 lượt miễn phí (xmas_free: share — không cần chia sẻ thật)
        if (wantShare) {
            const shFree = info.free && info.free.share;
            if (!shFree) {
                console.log("[NOEL-WEB] Mục Chia sẻ FB +1 lượt không khả dụng.");
            } else if (shFree.done) {
                console.log("[NOEL-WEB] Chia sẻ FB (+1 lượt): Hôm nay đã nhận rồi -> Bỏ qua.");
            } else {
                const res = await payClient.callApi("xmas_free", { kind: "share" });
                notes.push(`Chia sẻ FB +${res.added || 1} lượt`);
                console.log(`[NOEL-WEB] Chia sẻ FB thành công: +${res.added || 1} lượt (còn ${res.spins_left} lượt)!`);
                await sleep(300);
            }
        }

        // 3. Điểm danh PASS WEB 14 ngày (xmas_checkin)
        if (wantPass) {
            const p = info.checkin;
            const totalDays = (p && Array.isArray(p.gifts)) ? p.gifts.length : 14;
            if (!p) {
                console.log("[NOEL-WEB] Không có dữ liệu PASS WEB.");
            } else if (p.today_done) {
                console.log(`[NOEL-WEB] PASS WEB (${p.count}/${totalDays}): Hôm nay đã điểm danh rồi -> Bỏ qua.`);
            } else if (Number(p.count) >= totalDays) {
                console.log(`[NOEL-WEB] PASS WEB đã hoàn thành đủ ${p.count}/${totalDays} ngày.`);
            } else if ((Number(info.paid) || 0) < (Number(p.next_need) || 0)) {
                console.log(`[NOEL-WEB] PASS WEB chưa đủ mốc nạp mở khóa (đã nạp ${info.paid}, cần ${p.next_need}) -> Bỏ qua.`);
            } else {
                const res = await payClient.callApi("xmas_checkin", { player_id: playerId });
                const giftLabels = aggregateNoelItems(res && res.gift && res.gift.items, configs);
                lastRewards.push(...giftLabels);
                notes.push(`PASS ngày ${res.count}/${totalDays}${giftLabels.length ? ` (${giftLabels.join(", ")})` : ""}`);
                console.log(`[NOEL-WEB] Điểm danh PASS WEB ngày ${res.count}/${totalDays} thành công! Quà: ${giftLabels.join(", ") || "đã gửi thư"}`);
                await sleep(300);
            }
        }

        // 4. Phúc lợi toàn server (chỉ khi gọi thủ công action=fund)
        if (wantFund) {
            if (!info.fund || !info.fund.can) {
                console.log("[NOEL-WEB] Phúc lợi toàn server: Chưa có mốc mới để nhận.");
            } else {
                const res = await payClient.callApi("xmas_fund", { player_id: playerId });
                const giftLabels = aggregateNoelItems(res && res.items, configs);
                lastRewards.push(...giftLabels);
                notes.push(`Phúc lợi SV (${giftLabels.join(", ") || `+${info.fund.claimable} KC`})`);
                console.log(`[NOEL-WEB] Đã nhận Phúc lợi toàn server: ${giftLabels.join(", ")}`);
                await sleep(300);
            }
        }

        // 5. Quay Vòng Quay Noel thủ công (action=spin1 hoặc spin10)
        if (wantSpin) {
            const spinN = act === "spin10" ? 10 : 1;
            const curSpins = Number(info.spins_left) || 0;
            if (curSpins < spinN) {
                notes.push(`Không đủ lượt quay (${curSpins}/${spinN})`);
                console.log(`[NOEL-WEB] Không đủ lượt quay Noel (còn ${curSpins}, cần ${spinN}).`);
            } else {
                const res = await payClient.callApi("xmas_spin", { n: spinN, player_id: playerId });
                const allItems = [];
                for (const row of (Array.isArray(res && res.results) ? res.results : [])) {
                    if (row && Array.isArray(row.items)) allItems.push(...row.items);
                }
                const giftLabels = aggregateNoelItems(allItems, configs);
                if (Number(res && res.ryo) > 0) {
                    giftLabels.push(`${Number(res.ryo).toLocaleString("vi-VN")} Ryo`);
                }
                lastRewards.push(...giftLabels);
                notes.push(`Quay Noel ×${spinN}: ${giftLabels.length ? giftLabels.join(", ") : "Chúc may mắn lần sau"}`);
                console.log(`[NOEL-WEB] Quay Noel ×${spinN} thành công! Nhận: ${giftLabels.join(", ") || "Không trúng vật phẩm"}`);
                await sleep(300);
            }
        }

        // Làm mới trạng thái Noel sau khi thao tác để đồng bộ chính xác lên Website
        const freshInfo = await payClient.callApi("xmas_info", {});
        const snapshot = buildNoelStatusSnapshot(freshInfo, selectedChar, lastRewards);
        const noteStr = notes.length > 0 ? `Noel: ${notes.join(" | ")}` : "";
        const summary = notes.length > 0
            ? `Sự kiện Noel (${notes.join(" | ")}) • Còn ${snapshot.spins_left} lượt | PASS ${snapshot.pass_count}/${snapshot.pass_total}`
            : `Sự kiện Noel: Đã đồng bộ (Còn ${snapshot.spins_left} lượt | Điểm danh: ${snapshot.checkin_done ? "OK" : "Chưa"} | Share: ${snapshot.share_done ? "OK" : "Chưa"} | PASS ${snapshot.pass_count}/${snapshot.pass_total})`;

        console.log(`[NOEL-WEB] Hoàn tất: ${summary}`);
        return {
            ok: true,
            skipped: false,
            snapshot,
            notes,
            note: noteStr,
            summary
        };
    } finally {
        await payClient.logout();
    }
}

module.exports = {
    NOEL_PAY_API_BASE,
    NOEL_STATUS_PREFIX,
    pickNoelCharacter,
    parseNoelOptions,
    formatNoelItemLabel,
    runNoelEventTask
};
