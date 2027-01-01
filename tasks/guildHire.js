const { sleep, createGameClient } = require("../core/gameClient");

const HIRE_CONFIG_PREFIX = "hire_target_config_";
const HIRE_MIN_HOLD_SEC = 30 * 60; // Game yêu cầu tướng ở trại tối thiểu 30 phút mới được RemoveHire

function cleanPlayerName(raw) {
    return String(raw || "")
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\u00A0\s]+/g, "")
        .trim()
        .toLowerCase();
}

function normalizeHireConfig(raw) {
    const src = (raw && typeof raw === "object") ? raw : {};
    const ownerPlayerId = Math.max(0, Math.floor(Number(src.ownerPlayerId) || 0));
    const ownerName = String(src.ownerName || "").trim();
    const ownerAccountId = String(src.ownerAccountId || "").trim();
    return {
        enabled: Boolean(src.enabled),
        ownerAccountId,
        ownerPlayerId,
        ownerName,
        stopWhenMaxGold: src.stopWhenMaxGold !== undefined ? Boolean(src.stopWhenMaxGold) : true,
        autoRehireOwner: Boolean(src.autoRehireOwner)
    };
}

function buildFourHeroLineup(fullLineupCsv, hiredHeroId) {
    const hiredId = Number(hiredHeroId) || 0;
    const ids = String(fullLineupCsv || "")
        .split(",")
        .map((x) => Number(x.trim()) || 0)
        .filter((id) => id > 0 && id !== hiredId);
    const unique = [];
    for (const id of ids) {
        if (!unique.includes(id)) unique.push(id);
        if (unique.length >= 4) break;
    }
    return unique.join(",");
}

async function getServerTimeSec(client) {
    try {
        const res = await client.postRpc("ServerTime", []);
        const raw = Number(res && res.data && (res.data.time || res.data.server_time || res.data.now));
        if (Number.isFinite(raw) && raw > 1000000000) {
            return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
        }
    } catch (_e) {}
    return Math.floor(Date.now() / 1000);
}

async function createGuildHireManager({ client, account, configs, supabase, playerState }) {
    const noop = {
        isEnabled: () => false,
        pickForFight: async (fullLineupCsv) => ({ hireStr: "", lineupCsv: fullLineupCsv, picked: null }),
        recordBeforeFightSuccess: () => {},
        markHireFailed: () => {},
        getStats: () => ({ totalHires: 0, totalGoldSpent: 0, ownerRehiredHeroes: 0, ownerCollectedGold: 0 }),
        getSummaryNote: () => ""
    };

    if (!supabase || !supabase.hasConfig() || !account || !account.id) {
        return noop;
    }

    let cfg = normalizeHireConfig(null);
    try {
        const map = await supabase.getAppSettingsByPrefix(HIRE_CONFIG_PREFIX);
        cfg = normalizeHireConfig(map[`${HIRE_CONFIG_PREFIX}${account.id}`]);
    } catch (err) {
        console.log(`[GUILD-HIRE] Không đọc được cấu hình thuê lính: ${err.message}`);
        return noop;
    }

    if (!cfg.enabled || (!cfg.ownerPlayerId && !cfg.ownerName)) {
        return noop;
    }

    const ownerNameClean = cleanPlayerName(cfg.ownerName);
    const heroMap = (configs && configs.heroMap) || {};
    const disabledHeroIds = new Set();
    let ownerHires = [];
    let rotateCursor = 0;
    let rehireAttemptedThisSession = false;
    let loggedAllMaxStop = false;

    const stats = {
        totalHires: 0,
        totalGoldSpent: 0,
        ownerRehiredHeroes: 0,
        ownerCollectedGold: 0,
        resolvedOwnerName: cfg.ownerName || (cfg.ownerPlayerId ? `#${cfg.ownerPlayerId}` : "")
    };

    function matchesOwner(h) {
        if (!h) return false;
        const pid = Number(h.player_id) || 0;
        if (cfg.ownerPlayerId > 0 && pid === cfg.ownerPlayerId) return true;
        if (ownerNameClean) {
            const pName = cleanPlayerName(h.player_name);
            if (pName && (pName === ownerNameClean || pName.includes(ownerNameClean))) return true;
        }
        return false;
    }

    async function refreshGroupHires() {
        const res = await client.postRpc("GetGroupHires", []);
        if (!res.ok || !res.data || !Array.isArray(res.data.hires)) {
            console.log(`[GUILD-HIRE] Không lấy được danh sách lính Guild (GetGroupHires): ${res.error || "lỗi"}`);
            ownerHires = [];
            return ownerHires;
        }
        const matched = res.data.hires
            .filter(matchesOwner)
            .map((h) => ({
                player_id: Number(h.player_id) || 0,
                player_name: String(h.player_name || "").trim(),
                hero_id: Number(h.hero_id) || 0,
                hero_name: (heroMap[Number(h.hero_id)] && heroMap[Number(h.hero_id)].name) || `Hero_${h.hero_id}`,
                hero_lv: Number(h.hero_lv) || 0,
                cost_gold: Math.max(0, Number(h.cost_gold) || 0),
                hire_gold: Math.max(0, Number(h.hire_gold) || 0),
                max_gold: Math.max(0, Number(h.max_gold) || 0),
                camp_gold: Math.max(0, Number(h.camp_gold) || 0),
                hire_time: Number(h.hire_time) || 0
            }))
            .filter((h) => h.player_id > 0 && h.hero_id > 0);

        if (matched.length > 0 && matched[0].player_name) {
            stats.resolvedOwnerName = matched[0].player_name.replace(/[\u3164\u200B-\u200F\uFEFF]+/g, "").trim() || stats.resolvedOwnerName;
        }
        ownerHires = matched;
        return ownerHires;
    }

    async function tryAutoRehireOwner() {
        rehireAttemptedThisSession = true;
        if (!cfg.autoRehireOwner || !cfg.ownerAccountId) return false;
        if (cfg.ownerAccountId === account.id) return false;

        try {
            const ownerAcc = await supabase.getAccountById(cfg.ownerAccountId);
            if (!ownerAcc) {
                console.log(`[GUILD-HIRE] Không tìm thấy tài khoản chủ lính ID=${cfg.ownerAccountId} trên Supabase.`);
                return false;
            }
            if (account.owner_id && ownerAcc.owner_id && ownerAcc.owner_id !== account.owner_id) {
                console.log(`[GUILD-HIRE] Bỏ qua auto thu hồi lính: tài khoản chủ lính không thuộc cùng người dùng.`);
                return false;
            }

            const ownerLabel = ownerAcc.label || ownerAcc.game_user || "Owner";
            console.log(`\n[GUILD-HIRE] Cả ${ownerHires.length} tướng của [${stats.resolvedOwnerName}] đã chạm trần max_gold -> Đang đăng nhập [${ownerLabel}] để nhận Vàng & đặt lại chính xác các tướng đó...`);

            const ownerClient = createGameClient({
                username: ownerAcc.game_user,
                password: ownerAcc.game_pass,
                serverId: Number(ownerAcc.server_id) || 0,
                nrb: configs && configs.clientNrb
            });
            await ownerClient.login();

            const [hireRes, nowSec] = await Promise.all([
                ownerClient.postRpc("GetPlayerHires", []),
                getServerTimeSec(ownerClient)
            ]);
            if (!hireRes.ok || !hireRes.data || !Array.isArray(hireRes.data.hires)) {
                console.log(`[GUILD-HIRE] [${ownerLabel}] Lỗi GetPlayerHires: ${hireRes.error || "không có dữ liệu"}`);
                return false;
            }

            let rehired = 0;
            let collectedEst = 0;
            for (const h of hireRes.data.hires) {
                const hid = Number(h && h.hero_id) || 0;
                const hGold = Math.max(0, Number(h && h.hire_gold) || 0);
                const mGold = Math.max(0, Number(h && h.max_gold) || 0);
                const cGold = Math.max(0, Number(h && h.camp_gold) || 0);
                const hName = (heroMap[hid] && heroMap[hid].name) || `Hero_${hid}`;
                if (!hid) continue;
                if (mGold > 0 && hGold < mGold) {
                    console.log(`[GUILD-HIRE] [${ownerLabel}] ${hName} chưa đầy Vàng thuê (${hGold}/${mGold}) -> Giữ nguyên.`);
                    continue;
                }

                const elapsedSec = nowSec - (Number(h && h.hire_time) || 0);
                if (elapsedSec < HIRE_MIN_HOLD_SEC) {
                    const remainMin = Math.ceil((HIRE_MIN_HOLD_SEC - elapsedSec) / 60);
                    console.log(`[GUILD-HIRE] [${ownerLabel}] ${hName} mới ở trại ${Math.max(0, Math.floor(elapsedSec / 60))}p (cần đủ 30p, còn ~${remainMin}p) -> Chưa thể thu hồi.`);
                    continue;
                }

                const rmRes = await ownerClient.postRpc("RemoveHire", [hid]);
                if (!rmRes.ok) {
                    console.log(`[GUILD-HIRE] [${ownerLabel}] Lỗi RemoveHire(${hName}): ${rmRes.error || "lỗi"}`);
                    continue;
                }
                await sleep(400);

                const setRes = await ownerClient.postRpc("SetHire", [hid]);
                if (!setRes.ok) {
                    console.log(`[GUILD-HIRE] [${ownerLabel}] Đã thu Vàng ${hName} nhưng lỗi SetHire lại: ${setRes.error || "lỗi"}`);
                    continue;
                }

                rehired++;
                collectedEst += (hGold + cGold);
                console.log(`[GUILD-HIRE] [${ownerLabel}] Đã thu +${(hGold + cGold).toLocaleString("vi-VN")} Vàng & đặt lại [${hName}] thành công!`);
                await sleep(300);
            }

            if (rehired > 0) {
                stats.ownerRehiredHeroes += rehired;
                stats.ownerCollectedGold += collectedEst;
                try {
                    const freshOwner = await ownerClient.fetchPlayerState();
                    if (typeof supabase.updateAccountSnapshot === "function") {
                        await supabase.updateAccountSnapshot(ownerAcc.id, {
                            last_gold: Number(freshOwner.gold) || 0,
                            last_sp: Number(freshOwner.sp) || 0,
                            last_stone: Number(freshOwner.stone) || 0
                        });
                    }
                } catch (_e) {}

                await sleep(400);
                disabledHeroIds.clear();
                await refreshGroupHires();
                console.log(`[GUILD-HIRE] Đã làm mới danh sách lính Guild sau khi [${ownerLabel}] đặt lại ${rehired} tướng -> Tiếp tục thuê!`);
                return true;
            }
            return false;
        } catch (err) {
            console.log(`[GUILD-HIRE] Lỗi auto thu hồi & đặt lại lính chủ acc: ${err.message}`);
            return false;
        }
    }

    await refreshGroupHires();
    if (ownerHires.length === 0) {
        console.log(`[GUILD-HIRE] Không tìm thấy lính đánh thuê của [${stats.resolvedOwnerName}] trong Guild -> Đánh 5 tướng bình thường.`);
        return noop;
    }

    const brief = ownerHires
        .map((h) => `${h.hero_name}(Lv.${h.hero_lv}, ${h.hire_gold.toLocaleString("vi-VN")}/${h.max_gold.toLocaleString("vi-VN")})`)
        .join(", ");
    console.log(`[GUILD-HIRE] Đã bật tự thuê lính của [${stats.resolvedOwnerName}] (${ownerHires.length} tướng: ${brief}) | Dừng khi max_gold: ${cfg.stopWhenMaxGold ? "BẬT" : "TẮT"} | Tự thu & đặt lại acc chủ: ${cfg.autoRehireOwner && cfg.ownerAccountId ? "BẬT" : "TẮT"}`);

    function getEligibleList(curPlayer = playerState) {
        const ps = curPlayer || playerState;
        const myLv = Number(ps && ps.teamLv) || 999;
        const myGold = Number(ps && ps.gold) || 0;
        return ownerHires.filter((h) => {
            if (disabledHeroIds.has(h.hero_id)) return false;
            if (h.hero_lv > myLv) return false;
            if (h.cost_gold > myGold) return false;
            return true;
        });
    }

    return {
        isEnabled: () => ownerHires.length > 0,

        async pickForFight(fullLineupCsv, curPlayer = playerState) {
            let eligible = getEligibleList(curPlayer);
            if (eligible.length === 0) {
                return { hireStr: "", lineupCsv: fullLineupCsv, picked: null };
            }

            let picked = null;
            if (cfg.stopWhenMaxGold) {
                picked = eligible.find((h) => h.max_gold <= 0 || h.hire_gold < h.max_gold) || null;
                if (!picked) {
                    const anyMaxed = eligible.some((h) => h.max_gold > 0 && h.hire_gold >= h.max_gold);
                    if (anyMaxed && cfg.autoRehireOwner && cfg.ownerAccountId && !rehireAttemptedThisSession) {
                        const okRehire = await tryAutoRehireOwner();
                        if (okRehire) {
                            eligible = getEligibleList(curPlayer);
                            picked = eligible.find((h) => h.max_gold <= 0 || h.hire_gold < h.max_gold) || null;
                        }
                    }
                }
                if (!picked) {
                    if (!loggedAllMaxStop) {
                        loggedAllMaxStop = true;
                        console.log(`[GUILD-HIRE] Toàn bộ lính hợp lệ của [${stats.resolvedOwnerName}] đã đầy max_gold -> Chuyển về đánh 5 tướng bình thường.`);
                    }
                    return { hireStr: "", lineupCsv: fullLineupCsv, picked: null };
                }
            } else {
                picked = eligible[rotateCursor % eligible.length];
                rotateCursor++;
            }

            const fourCsv = buildFourHeroLineup(fullLineupCsv, picked.hero_id);
            if (!fourCsv) {
                return { hireStr: "", lineupCsv: fullLineupCsv, picked: null };
            }

            return {
                hireStr: `${picked.player_id}_${picked.hero_id}`,
                lineupCsv: fourCsv,
                picked
            };
        },

        recordBeforeFightSuccess(picked, curPlayer = playerState) {
            if (!picked) return;
            picked.hire_gold += picked.cost_gold;
            const ps = curPlayer || playerState;
            if (ps && typeof ps.gold === "number") {
                ps.gold = Math.max(0, ps.gold - picked.cost_gold);
            }
            stats.totalHires++;
            stats.totalGoldSpent += picked.cost_gold;
            const capTxt = picked.max_gold > 0 ? `${Math.min(picked.hire_gold, picked.max_gold).toLocaleString("vi-VN")}/${picked.max_gold.toLocaleString("vi-VN")}` : `${picked.hire_gold.toLocaleString("vi-VN")}`;
            console.log(`[GUILD-HIRE] Đã thuê [${picked.hero_name}] của [${stats.resolvedOwnerName}] (-${picked.cost_gold.toLocaleString("vi-VN")} Vàng | Vàng thuê: ${capTxt})`);
        },

        markHireFailed(picked, errMsg = "") {
            if (!picked) return;
            disabledHeroIds.add(picked.hero_id);
            console.log(`[GUILD-HIRE] Thuê [${picked.hero_name}] lỗi (${errMsg || "lỗi"}) -> Tạm bỏ qua tướng này & thử lại không thuê lính.`);
        },

        getStats: () => ({ ...stats }),

        getSummaryNote() {
            if (stats.totalHires <= 0 && stats.ownerRehiredHeroes <= 0) return "";
            const parts = [];
            if (stats.totalHires > 0) {
                parts.push(`Thuê lính ${stats.resolvedOwnerName}: ${stats.totalHires} lượt`);
            }
            if (stats.ownerRehiredHeroes > 0) {
                parts.push(`tự thu & đặt lại ${stats.ownerRehiredHeroes} tướng (+${stats.ownerCollectedGold.toLocaleString("vi-VN")} Vàng)`);
            }
            return ` | ${parts.join(" • ")}`;
        }
    };
}

module.exports = {
    HIRE_CONFIG_PREFIX,
    HIRE_MIN_HOLD_SEC,
    cleanPlayerName,
    normalizeHireConfig,
    buildFourHeroLineup,
    createGuildHireManager
};
