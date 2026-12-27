const { sleep } = require("../core/gameClient");

const SCHOOL_STUDY_DELAY_MS = 800; // 0.8s giữa mỗi lần học để an toàn rate-limit (50 lần ~ 40s)
const DEFAULT_SCHOOL_COUNT = 50;
const MAX_SCHOOL_COUNT = 100;
const SCHOOL1_INDEX = 1;           // school_1 (Giáo trình cơ bản, ID 1101, giá 10.000 Vàng)
const DEFAULT_SCHOOL1_COST = 10000;

function parseSchoolOptions(rawStr = "") {
    const out = {
        count: DEFAULT_SCHOOL_COUNT
    };
    for (const part of String(rawStr || "").split(",")) {
        const [k, v] = part.split("=").map((s) => String(s || "").trim().toLowerCase());
        if (k === "count") {
            const n = Number(v);
            if (Number.isFinite(n) && n >= 1) {
                out.count = Math.max(1, Math.min(MAX_SCHOOL_COUNT, Math.round(n)));
            }
        }
    }
    return out;
}

function formatSchoolDropLabel(drop, configs) {
    if (!drop || typeof drop !== "object") return "";
    const itemId = Number(drop.item_id || drop.id) || 0;
    const itemType = Number(drop.item_type || drop.type) || 0;
    if (itemId > 0) {
        if (itemType === 2 || (!configs.itemMap[itemId] && configs.equipMap && configs.equipMap[itemId])) {
            const eq = configs.equipMap && configs.equipMap[itemId];
            return (eq && eq.name) || `Trang bị #${itemId}`;
        }
        const it = configs.itemMap && configs.itemMap[itemId];
        if (it && it.name) return it.name;
    }
    if (drop.name) return String(drop.name);
    if (itemId > 0) return `Bí kíp #${itemId}`;
    return "Vật phẩm";
}

async function runNinjaSchoolTask(client, configs, playerState, options = {}) {
    const targetCount = Math.max(1, Math.min(MAX_SCHOOL_COUNT, Number(options.count) || DEFAULT_SCHOOL_COUNT));
    const gv = (configs && configs.globalVarMap) || {};
    const schoolMap = (configs && configs.schoolMap) || {};

    const openLv = Number(gv.SCHOOL_OPEN_LV) || 52;
    const notFightVipLv = Number(gv.SCHOOL_NOT_FIGHT_VIP_LV) || 3;

    if (playerState.teamLv > 0 && playerState.teamLv < openLv) {
        return {
            completed: 0,
            targetCount,
            totalGoldSpent: 0,
            playerState,
            summary: `Học Viện Bí Kíp: Chưa đủ cấp mở (Team Lv.${playerState.teamLv}/${openLv})`
        };
    }

    // Bước 1: Mở giao diện Học Viện giống client thật -> PlayerSchoolInfo([])
    const infoRes = await client.postRpc("PlayerSchoolInfo", []);
    if (!infoRes.ok || !infoRes.data || !infoRes.data.playerSchool) {
        return {
            completed: 0,
            targetCount,
            totalGoldSpent: 0,
            playerState,
            summary: `Học Viện Bí Kíp: Lỗi PlayerSchoolInfo (${infoRes.error || "không có dữ liệu"})`
        };
    }

    const ps = infoRes.data.playerSchool;
    const school1Id = Number(ps.school_1) || 1101;
    const schoolCfg = schoolMap[school1Id] || schoolMap[1101] || {
        id: school1Id,
        name: "Giáo trình cơ bản",
        training_cost: DEFAULT_SCHOOL1_COST,
        cost_type: 1,
        need_fight: 0
    };

    const costType = Number(schoolCfg.cost_type) || 1;
    const trainingCost = Number(schoolCfg.training_cost) || DEFAULT_SCHOOL1_COST;
    const needFight = Number(schoolCfg.need_fight) || 0;
    const schoolName = String(schoolCfg.name || "Giáo trình cơ bản");

    // Bảo vệ an toàn: chỉ chạy khi đúng school1 dùng Vàng (cost_type === 1), tuyệt đối không trừ KC
    if (costType !== 1) {
        return {
            completed: 0,
            targetCount,
            totalGoldSpent: 0,
            playerState,
            summary: `Học Viện Bí Kíp: Dừng an toàn vì school1 (${school1Id}) không dùng Vàng (cost_type=${costType})`
        };
    }

    if (needFight !== 0 && playerState.vipLv < notFightVipLv) {
        return {
            completed: 0,
            targetCount,
            totalGoldSpent: 0,
            playerState,
            summary: `Học Viện Bí Kíp: ${schoolName} yêu cầu đánh trận (cần VIP ${notFightVipLv}+ để học nhanh)`
        };
    }

    console.log(
        `\n[HOC-VIEN] Bắt đầu học [${schoolName}] (school1 • ID=${school1Id}) | Mục tiêu: ${targetCount} lần` +
        ` | Giá: ${trainingCost.toLocaleString("vi-VN")} Vàng/lần (Tổng dự kiến: ${(trainingCost * targetCount).toLocaleString("vi-VN")} Vàng)` +
        ` | Vàng hiện có: ${playerState.gold.toLocaleString("vi-VN")}`
    );

    let completed = 0;
    let totalGoldSpent = 0;
    let stopReason = "";
    const dropCounts = Object.create(null);

    for (let i = 1; i <= targetCount; i++) {
        if (playerState.gold < trainingCost) {
            stopReason = `Hết Vàng (còn ${playerState.gold.toLocaleString("vi-VN")} / cần ${trainingCost.toLocaleString("vi-VN")} Vàng)`;
            console.log(`[HOC-VIEN] [Lần ${i}/${targetCount}] Dừng: ${stopReason}`);
            break;
        }

        const res = await client.postRpc("CompleteSchoolWithoutFight", [SCHOOL1_INDEX]);
        if (!res.ok) {
            stopReason = res.error || "Lỗi CompleteSchoolWithoutFight";
            console.log(`[HOC-VIEN] [Lần ${i}/${targetCount}] Dừng: ${stopReason}`);
            break;
        }

        completed++;
        totalGoldSpent += trainingCost;
        playerState.gold = Math.max(0, playerState.gold - trainingCost);

        const items = (res.data && Array.isArray(res.data.items)) ? res.data.items : [];
        for (const it of items) {
            const name = formatSchoolDropLabel(it, configs);
            const qty = Number(it && (it.amount || it.num)) || 1;
            if (name) {
                dropCounts[name] = (dropCounts[name] || 0) + qty;
            }
        }

        if (i === 1 || i % 10 === 0 || i === targetCount) {
            console.log(`[HOC-VIEN] Tiến độ: ${completed}/${targetCount} lần (-${totalGoldSpent.toLocaleString("vi-VN")} Vàng | Vàng còn ~${playerState.gold.toLocaleString("vi-VN")})`);
        }

        if (i < targetCount) {
            await sleep(SCHOOL_STUDY_DELAY_MS);
        }
    }

    // Làm mới trạng thái Học Viện & thông số tài khoản sau khi học xong
    await client.postRpc("PlayerSchoolInfo", []).catch(() => {});
    const freshPlayer = await client.fetchPlayerState();

    const dropPreview = Object.entries(dropCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([n, q]) => `${n} ×${q.toLocaleString("vi-VN")}`)
        .join(", ");
    const reasonSuffix = stopReason ? ` • ${stopReason}` : "";
    const summary = `Học Viện Bí Kíp (school1): ${completed}/${targetCount} lần (-${totalGoldSpent.toLocaleString("vi-VN")} Vàng)${dropPreview ? ` | Nhận: ${dropPreview}` : ""}${reasonSuffix}`;

    console.log(`[HOC-VIEN] Hoàn tất: ${summary}`);
    return {
        completed,
        targetCount,
        totalGoldSpent,
        playerState: freshPlayer,
        summary
    };
}

module.exports = {
    SCHOOL_STUDY_DELAY_MS,
    DEFAULT_SCHOOL_COUNT,
    MAX_SCHOOL_COUNT,
    parseSchoolOptions,
    runNinjaSchoolTask
};
