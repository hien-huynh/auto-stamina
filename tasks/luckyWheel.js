const { sleep } = require("../core/gameClient");

const LUCKY_SPIN_DELAY_MS = 1000; // 1s giữa mỗi lần quay
const LUCKY_DAILY_MAX = 30;
const DEFAULT_LUCKY_ID = 9002;
const DEFAULT_LUCKY_TAB = 2;

function getTodayVnDateKey() {
    const vn = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const y = vn.getUTCFullYear();
    const m = String(vn.getUTCMonth() + 1).padStart(2, "0");
    const d = String(vn.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function parseLuckyOptions(rawStr = "") {
    const out = {
        count: 10,
        luckyId: DEFAULT_LUCKY_ID,
        tab: DEFAULT_LUCKY_TAB
    };
    for (const part of String(rawStr || "").split(",")) {
        const [k, v] = part.split("=").map((s) => String(s || "").trim().toLowerCase());
        if (k === "count") out.count = Math.max(1, Math.min(LUCKY_DAILY_MAX, Number(v) || 10));
        if (k === "luckyid") out.luckyId = Number(v) || DEFAULT_LUCKY_ID;
        if (k === "tab") out.tab = Number(v) || DEFAULT_LUCKY_TAB;
    }
    return out;
}

function getLuckyRewardName(itemType, itemId, configs) {
    const t = Number(itemType);
    const id = Number(itemId);
    if (t === 1) {
        return (configs && configs.itemMap && configs.itemMap[id] && configs.itemMap[id].name) || `Vật phẩm #${id}`;
    }
    if (t === 2) {
        const eq = configs && configs.equipMap && configs.equipMap[id];
        const tag = (eq && Number(eq.type) === 2) ? " [Bí Kíp]" : "";
        return ((eq && eq.name) || `Trang bị #${id}`) + tag;
    }
    const map = {
        3: "Vàng",
        4: "Kim Cương",
        5: "Thể Lực (SP)",
        6: "Điểm Đấu Trường",
        7: "Điểm Kage",
        8: "Điểm Tranh Bá",
        9: "Điểm Bang",
        10: "EXP Đội"
    };
    return map[t] || `Loại ${t} (#${id})`;
}

async function runLuckyWheelTask(client, configs, playerState, account, options = {}) {
    const reqCount = Math.max(1, Math.min(LUCKY_DAILY_MAX, Number(options.count) || 10));
    const luckyId = Number(options.luckyId) || DEFAULT_LUCKY_ID;
    const tab = Number(options.tab) || DEFAULT_LUCKY_TAB;
    const todayKey = getTodayVnDateKey();

    // Nếu là ngày mới -> xóa hết vật phẩm đã quay của ngày hôm trước, chỉ giữ dữ liệu của ngày hôm nay
    const prev = (account && account.last_lucky_spin && typeof account.last_lucky_spin === "object")
        ? account.last_lucky_spin
        : null;
    const isSameDay = Boolean(prev && prev.date_vn === todayKey);

    let usedToday = isSameDay ? (Number(prev.used) || 0) : 0;
    const rewardMap = Object.create(null);

    if (isSameDay && Array.isArray(prev.items)) {
        for (const it of prev.items) {
            if (!it || !it.name) continue;
            const key = `${Number(it.item_type) || 0}_${Number(it.item_id) || 0}_${it.name}`;
            rewardMap[key] = {
                name: String(it.name),
                item_type: Number(it.item_type) || 0,
                item_id: Number(it.item_id) || 0,
                qty: Number(it.qty) || 0
            };
        }
    }

    // Gọi LuckyInfo & PlayerLuckyInfo giống luồng người thật để đồng bộ chính xác số lượt đã quay từ server (kể cả quay tay)
    await client.postRpc("LuckyInfo", []);
    const pLuckyRes = await client.postRpc("PlayerLuckyInfo", [luckyId]);
    if (pLuckyRes.ok && pLuckyRes.data && typeof pLuckyRes.data === "object") {
        const liveField = tab === 1 ? "gold" : (tab === 3 ? "item" : "stone");
        if (pLuckyRes.data[liveField] !== undefined) {
            const liveUsed = Number(pLuckyRes.data[liveField]) || 0;
            usedToday = Math.max(usedToday, liveUsed);
        }
    }

    const remainToday = Math.max(0, LUCKY_DAILY_MAX - usedToday);
    const spinGoal = Math.min(reqCount, remainToday);

    console.log(`\n[VONG-QUAY] Bắt đầu quay ID=${luckyId} (tab=${tab}) | Đã quay hôm nay (server): ${usedToday}/${LUCKY_DAILY_MAX} | Mục tiêu phiên này: ${spinGoal} lượt (delay ${LUCKY_SPIN_DELAY_MS}ms)`);

    let spunCount = 0;
    let stopReason = "";
    const sessionRewards = Object.create(null);

    if (spinGoal <= 0) {
        stopReason = `Đã hết lượt quay hôm nay (${usedToday}/${LUCKY_DAILY_MAX})`;
        console.log(`[VONG-QUAY] ${stopReason}`);
    } else {
        for (let i = 1; i <= spinGoal; i++) {
            const res = await client.postRpc("Lucky", [luckyId, tab, 1]);
            if (!res.ok || !res.data || !Array.isArray(res.data.logs) || res.data.logs.length === 0) {
                stopReason = res.error || "Không thể quay thêm (hết lượt hoặc hết vật phẩm quay)";
                console.log(`[VONG-QUAY] [Lần ${i}/${spinGoal}] Dừng: ${stopReason}`);
                break;
            }

            const log = res.data.logs[0];
            const itemType = Number(log.item_type) || 0;
            const itemId = Number(log.item || log.item_id) || 0;
            const name = getLuckyRewardName(itemType, itemId, configs);
            const qty = Number(log.item_amount) || 1;

            spunCount++;
            usedToday = Math.min(LUCKY_DAILY_MAX, usedToday + 1);

            const key = `${itemType}_${itemId}_${name}`;
            if (!rewardMap[key]) {
                rewardMap[key] = { name, item_type: itemType, item_id: itemId, qty: 0 };
            }
            rewardMap[key].qty += qty;
            sessionRewards[name] = (sessionRewards[name] || 0) + qty;

            console.log(`[VONG-QUAY] [Lần ${i}/${spinGoal}] Nhận: ${name} x${qty} (Hôm nay: ${usedToday}/${LUCKY_DAILY_MAX})`);

            if (i < spinGoal) {
                await sleep(LUCKY_SPIN_DELAY_MS);
            }
        }
    }

    const freshPlayer = await client.fetchPlayerState();
    const itemsArr = Object.values(rewardMap).sort((a, b) => b.qty - a.qty);
    const luckySnapshot = {
        date_vn: todayKey,
        used: usedToday,
        max: LUCKY_DAILY_MAX,
        lucky_id: luckyId,
        tab,
        items: itemsArr,
        updated_at: new Date().toISOString()
    };

    const sessionList = Object.entries(sessionRewards)
        .map(([n, q]) => `${n} x${q.toLocaleString("vi-VN")}`)
        .slice(0, 5)
        .join(", ");
    const reasonSuffix = stopReason ? ` • ${stopReason}` : "";
    const summary = `Vòng Quay: ${spunCount}/${reqCount} lượt (Hôm nay ${usedToday}/${LUCKY_DAILY_MAX})${sessionList ? ` | Nhận: ${sessionList}` : ""}${reasonSuffix}`;

    return {
        spunCount,
        usedToday,
        luckySnapshot,
        playerState: freshPlayer,
        summary
    };
}

module.exports = {
    LUCKY_SPIN_DELAY_MS,
    LUCKY_DAILY_MAX,
    parseLuckyOptions,
    runLuckyWheelTask
};
