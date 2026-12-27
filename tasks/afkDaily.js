const { MIN_SP_TO_CONTINUE, sleep } = require("../core/gameClient");
const { runAutoOccupyBoneTreasureIf1AM } = require("./treasure");
const { runAutoArenaMultiRounds } = require("./arena");
const { runHuntTargetsAndDefaults } = require("./huntFragments");
const { runSweepTask, sweepStoryChaptersForDailyMissions } = require("./sweepDaily");
const { runNinjaMissionTask } = require("./ninjaMission");
const { runNinjaSchoolTask } = require("./ninjaSchool");
const { NOEL_STATUS_PREFIX, runNoelEventTask } = require("./noelEvent");
const {
    tryAutoClaimDailyFreeSp,
    fetchDailyWelfare,
    claimDailyWelfare,
    claimDailyWelfareByKinds,
    claimDailyMissions,
    claimEarlyFreeDailyMissions
} = require("./dailyWelfare");
const {
    runDailySignIn,
    tryOpenOneFreeBronzeBox,
    runMercenaryHireDaily,
    runUpgradeSkill3Times,
    runFeedBeastOneSmallBone,
    runGuildWar4Fights,
    runCrossWorldBoss5Fights
} = require("./afkExtras");

const AFK_CONFIG_PREFIX = "afk_daily_config_";
const SP_WELFARE_KIND = 1020;     // Phúc Lợi Thể Lực (cộng thêm SP sau khi mua SP)
const SCHOOL_WELFARE_KIND = 1010; // Phúc Lợi Học Viện Bí Kíp (mốc 50 lần)

const AFK_DEFAULT_CONFIG = {
    enabled: false,
    buySp5: true,
    buyGold5: true,
    sweepAll: true,
    ninjaMission25: true,
    school50: true,
    freeBronzeBox: true,
    dailyMiscTasks: true, // Chiếm cứ điểm #3 + Thuê lính + Nâng 3 kỹ năng + 1 Xương nhỏ vĩ thú + Quét bù ải 22h
    arena20: true,
    guildWar: true,
    crossBoss: true,
    huntFragments: true,  // Săn mảnh tự động lúc 19:15 (sau Chiến Bang), 21:15 (sau ĐT) và 23:15 (KHÔNG tự học thuật)
    noelEvent: true,      // Sự kiện web Noel (Điểm danh +1 lượt, Chia sẻ FB +1 lượt, Điểm danh PASS WEB 14 ngày)
    autoClaim: true
};

const VALID_AFK_SLOTS = [
    "morning_daily",
    "gold_school_arena",
    "boss_lucky_arena",
    "noon_sp_arena",
    "afternoon_arena",
    "mid_afternoon_arena",
    "evening_sp_arena",
    "guild_war_boss",
    "night_sp_arena",
    "final_sweep",
    "late_night_hunt"
];

const AFK_SLOT_LABELS = {
    morning_daily: "Ca 07:15 (Dọn Daily Sáng)",
    gold_school_arena: "Ca 08:15 (Vàng + Bí Kíp + ĐT)",
    boss_lucky_arena: "Ca 10:15 (Boss TG + Rương + ĐT)",
    noon_sp_arena: "Ca 12:15 (SP 12h + Rương + ĐT)",
    afternoon_arena: "Ca 14:15 (Rương #5 + ĐT)",
    mid_afternoon_arena: "Ca 16:15 (Đấu Trường Chiều)",
    evening_sp_arena: "Ca 18:15 (SP 18h + ĐT)",
    guild_war_boss: "Ca 19:15 (Chiến Bang + Boss TG + Săn Mảnh)",
    night_sp_arena: "Ca 21:15 (SP 21h + ĐT + Săn Mảnh)",
    final_sweep: "Ca 22:15 (Tổng Kiểm Tra & Chốt Sổ)",
    late_night_hunt: "Ca 23:15 (Săn Mảnh Đêm)"
};

function normalizeAfkConfig(raw) {
    const src = (raw && typeof raw === "object") ? raw : {};
    const out = { ...AFK_DEFAULT_CONFIG };
    for (const k of Object.keys(AFK_DEFAULT_CONFIG)) {
        if (src[k] !== undefined) out[k] = Boolean(src[k]);
    }
    return out;
}

function parseAfkSlotFromInput(rawSlot = "", rawSweepTasks = "") {
    const direct = String(rawSlot || "").trim().toLowerCase();
    if (direct && VALID_AFK_SLOTS.includes(direct)) return direct;

    for (const part of String(rawSweepTasks || "").split(",")) {
        const [k, v] = part.split("=").map((s) => String(s || "").trim().toLowerCase());
        if (k === "slot" && VALID_AFK_SLOTS.includes(v)) return v;
    }
    return "auto";
}

// 11 mốc đều đặt tại phút :15 VN (cron-job.org: hours [7,8,10,12,14,16,18,19,21,22,23], minutes [15])
function resolveAfkSlotByVnTime(nowMs = Date.now()) {
    const vn = new Date(Number(nowMs) + 7 * 60 * 60 * 1000);
    const mins = vn.getUTCHours() * 60 + vn.getUTCMinutes();

    if (mins >= 6 * 60 + 50 && mins < 8 * 60 + 5) return "morning_daily";        // 07:15
    if (mins >= 8 * 60 + 5 && mins < 9 * 60 + 45) return "gold_school_arena";    // 08:15 (sau 08:05 Kage mở)
    if (mins >= 9 * 60 + 45 && mins < 12 * 60) return "boss_lucky_arena";        // 10:15
    if (mins >= 12 * 60 && mins < 13 * 60 + 45) return "noon_sp_arena";          // 12:15 (khung SP 12h-14h)
    if (mins >= 13 * 60 + 45 && mins < 16 * 60) return "afternoon_arena";        // 14:15
    if (mins >= 16 * 60 && mins < 18 * 60) return "mid_afternoon_arena";         // 16:15
    if (mins >= 18 * 60 && mins < 19 * 60 + 5) return "evening_sp_arena";        // 18:15 (khung SP 18h-20h, xong trước 19:55)
    if (mins >= 19 * 60 + 5 && mins < 21 * 60) return "guild_war_boss";          // 19:15 (Chiến Bang -> Boss TG -> Săn mảnh sau cùng)
    if (mins >= 21 * 60 && mins < 22 * 60) return "night_sp_arena";              // 21:15 (sau 21:05 tổng kết, SP 21h -> ĐT -> Săn mảnh sau cùng)
    if (mins >= 22 * 60 && mins < 23 * 60) return "final_sweep";                 // 22:15 (Tổng kiểm tra & Chốt sổ)
    if (mins >= 23 * 60) return "late_night_hunt";                               // 23:15 (Săn mảnh đêm xả sạch SP)
    return "morning_daily";
}

async function getSchoolProgressToday(client, configs, playerState) {
    try {
        const w = await fetchDailyWelfare(client, configs, playerState);
        const grp = (w && Array.isArray(w.groups))
            ? w.groups.find((g) => Number(g.kind) === SCHOOL_WELFARE_KIND)
            : null;
        if (!grp || !Array.isArray(grp.items) || grp.items.length === 0) return 0;
        let maxProc = 0;
        for (const it of grp.items) {
            maxProc = Math.max(maxProc, Number(it && it.process) || 0);
        }
        return maxProc;
    } catch (_e) {
        return 0;
    }
}

async function runStepSafe(label, fn, notes) {
    try {
        const res = await fn();
        if (res && typeof res === "string" && res.trim()) {
            notes.push(res.trim());
        } else if (res && res.note) {
            notes.push(String(res.note).trim());
        }
        return res;
    } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        console.log(`[AFK-DAILY] [${label}] Lỗi ngoại lệ: ${msg} -> Tiếp tục tác vụ kế tiếp.`);
        notes.push(`${label}: lỗi`);
        return null;
    }
}

async function runClaimAllReady(client, configs, playerState, notes) {
    let curState = playerState;
    let latestWelfare = null;

    const mRes = await runStepSafe("Nhận NV Ngày", async () => {
        const out = await claimDailyMissions(client, configs, curState, null);
        if (out && out.playerState) curState = out.playerState;
        if (out && out.dailyWelfare) latestWelfare = out.dailyWelfare;
        return out && out.claimedCount > 0 ? { note: `Nhận ${out.claimedCount} NV ngày` } : null;
    }, notes);

    const wRes = await runStepSafe("Nhận Phúc Lợi", async () => {
        const out = await claimDailyWelfare(client, configs, curState, null);
        if (out && out.playerState) curState = out.playerState;
        if (out && out.dailyWelfare) latestWelfare = out.dailyWelfare;
        return out && out.claimedCount > 0 ? { note: `Nhận ${out.claimedCount} phúc lợi` } : null;
    }, notes);

    return { playerState: curState, dailyWelfare: latestWelfare, mRes, wRes };
}

/**
 * Thực thi 1 ca trong lịch AFK Full Daily cho 1 tài khoản.
 * Không đụng vào Tháp Vô Tận (#20), không dùng Vàng mở Rương Đồng, không dùng KC mua Thẻ Càn Quét / Boss Tinh Anh.
 */
async function runAfkDailyForAccount({
    client,
    account,
    configs,
    sbCatalogMap = Object.create(null),
    supabase = null,
    playerState: initPlayerState,
    heros,
    lineupCsv = "",
    ownedItems,
    ownedEquips = Object.create(null),
    collectedMap = Object.create(null),
    afkConfig,
    slot = "auto",
    arenaOptions = {},
    noelFetchFn = null
}) {
    const cfg = normalizeAfkConfig(afkConfig);
    const resolvedSlot = VALID_AFK_SLOTS.includes(slot) ? slot : resolveAfkSlotByVnTime();
    const slotLabel = AFK_SLOT_LABELS[resolvedSlot] || resolvedSlot;

    let playerState = initPlayerState;
    let latestWelfare = null;
    let luckySnapshot = null;
    const notes = [];

    console.log(`\n==================================================`);
    console.log(`[AFK-DAILY] Khởi chạy ${slotLabel} (slot=${resolvedSlot}) cho [${account && account.label ? account.label : "Account"}]`);
    console.log(`==================================================`);

    // Helper: Sự kiện web Noel (Điểm danh +1 lượt, Chia sẻ FB +1 lượt không cần share thật, Điểm danh PASS WEB 14 ngày)
    const runAfkNoelDaily = async () => {
        if (!cfg.noelEvent) return null;
        if (!account || !account.game_user || !account.game_pass) return null;
        const out = await runNoelEventTask({
            account,
            configs,
            playerState,
            action: "daily_all",
            fetchFn: typeof noelFetchFn === "function" ? noelFetchFn : fetch
        });
        if (out && out.snapshot && supabase && typeof supabase.upsertAppSetting === "function" && account.id) {
            await supabase.upsertAppSetting(`${NOEL_STATUS_PREFIX}${account.id}`, out.snapshot);
        }
        return out && out.note ? { note: out.note } : null;
    };

    // Helper: Săn mảnh mục tiêu & mảnh default (KHÔNG gọi upgradeHero -> tuyệt đối không tự học thuật cho ninja)
    const runAfkFragmentHunt = async () => {
        if (!cfg.huntFragments) return null;
        if (!supabase || typeof supabase.hasConfig !== "function") {
            console.log("[AFK-HUNT] Thiếu kết nối Supabase để đọc danh sách mục tiêu/mảnh default -> Bỏ qua.");
            return null;
        }
        if ((Number(playerState && playerState.sp) || 0) < MIN_SP_TO_CONTINUE) {
            console.log(`[AFK-HUNT] Thể lực hiện tại thấp (${playerState.sp} < ${MIN_SP_TO_CONTINUE} SP) -> Bỏ qua săn mảnh.`);
            return null;
        }
        const beforeTotal = Object.values(collectedMap).reduce((s, x) => s + (Number(x && x.gained) || 0), 0);
        const huntOut = await runHuntTargetsAndDefaults({
            client,
            account,
            configs,
            sbCatalogMap,
            supabase,
            playerState,
            heros,
            lineupCsv,
            ownedItems,
            ownedEquips,
            collectedMap
        });
        if (huntOut && huntOut.playerState) playerState = huntOut.playerState;
        const afterTotal = Object.values(collectedMap).reduce((s, x) => s + (Number(x && x.gained) || 0), 0);
        const gained = Math.max(0, afterTotal - beforeTotal);
        return gained > 0
            ? { note: `Săn mảnh +${gained} mảnh/thuật (SP còn ${playerState.sp})` }
            : { note: `Săn mảnh xong (SP còn ${playerState.sp})` };
    };

    // Helper: làm mới túi đồ cho Thẻ Càn Quét / Xương Thú Nhỏ sau khi nhận thưởng
    const refreshOwnedItems = async () => {
        try {
            const bagRes = await client.postRpc("BagInfo", []);
            if (bagRes.ok && bagRes.data && bagRes.data.items) {
                for (const k of Object.keys(ownedItems)) delete ownedItems[k];
                for (const key in bagRes.data.items) {
                    const it = bagRes.data.items[key];
                    if (it && it.item_id) ownedItems[Number(it.item_id)] = Number(it.amount) || 0;
                }
            }
        } catch (_e) {}
    };

    // Tự động nhận SP miễn phí nếu đang rơi đúng khung 12h-14h / 18h-20h / 21h-24h
    await runStepSafe("SP miễn phí", async () => {
        const spRes = await tryAutoClaimDailyFreeSp(client, configs, playerState);
        if (spRes && spRes.claimed) {
            if (spRes.playerState) playerState = spRes.playerState;
            return { note: `Nhận SP (${spRes.slot ? spRes.slot.label : "free"}) +${spRes.addedSp}` };
        }
        return null;
    }, notes);

    // =========================================================================
    // CA 1: 07:15 VN — DỌN DAILY SÁNG
    // Điểm danh -> Sự kiện Noel (Điểm danh + Chia sẻ FB + PASS WEB) -> Nhận sớm VIP/Thẻ -> Chiếm cứ điểm #3 -> Thuê lính
    // -> Rương Đồng free #1 -> Mua SP 5/5 -> Nhận Phúc Lợi SP (kind=1020)
    // -> Càn quét tất cả (tự mua SP 1-lần-1) -> Nhiệm vụ Ninja 25/25 (Vàng -> KC, mua SP 1-lần-1)
    // -> Nhận thưởng NV & Phúc Lợi
    // =========================================================================
    if (resolvedSlot === "morning_daily") {
        await runStepSafe("Điểm danh", () => runDailySignIn(client), notes);

        if (cfg.noelEvent) {
            await runStepSafe("Sự kiện Noel", runAfkNoelDaily, notes);
        }

        if (cfg.autoClaim) {
            await runStepSafe("Nhận sớm thẻ VIP", async () => {
                const early = await claimEarlyFreeDailyMissions(client, configs, playerState);
                if (early && early.playerState) playerState = early.playerState;
                if (early && early.dailyWelfare) latestWelfare = early.dailyWelfare;
                if (early && early.claimedCount > 0) {
                    await refreshOwnedItems();
                    return { note: `Nhận sớm ${early.claimedCount} NV thẻ/VIP` };
                }
                return null;
            }, notes);
        }

        if (cfg.dailyMiscTasks) {
            // BẮT BUỘC: Chiếm cứ điểm lượt 3 TRƯỚC, sau đó mới Cử lính đánh thuê!
            await runStepSafe("Chiếm cứ điểm #3", async () => {
                const occ = await runAutoOccupyBoneTreasureIf1AM(client, heros, configs.heroMap, { force: true });
                if (occ && occ.occupiedCount > 0) return { note: `Chiếm CĐ +${occ.occupiedCount}` };
                return null;
            }, notes);

            await runStepSafe("Cử lính đánh thuê", () => runMercenaryHireDaily(client, heros, playerState), notes);
        }

        if (cfg.freeBronzeBox) {
            await runStepSafe("Rương đồng free", () => tryOpenOneFreeBronzeBox(client, configs), notes);
        }

        if (cfg.buySp5) {
            await runStepSafe("Mua SP 5/5", async () => {
                const st = await client.fetchSpBuyStatus(configs.spBuyTiers, playerState.vipLv);
                const need = Math.max(0, 5 - (Number(st.boughtToday) || 0));
                if (need <= 0) {
                    console.log(`[AFK-DAILY] Đã mua đủ ${st.boughtToday}/5 lượt SP hôm nay -> Bỏ qua.`);
                    return null;
                }
                const bRes = await client.buyStaminaTimes(need, configs.spBuyTiers, playerState);
                if (bRes && bRes.playerState) playerState = bRes.playerState;
                if (bRes && bRes.bought > 0) {
                    return { note: `Mua SP ${bRes.bought} lượt (+${bRes.totalSpAdded} SP)` };
                }
                return null;
            }, notes);

            // Nhận NGAY toàn bộ Phúc Lợi Thể Lực (kind = 1020) để cộng thêm SP trước khi Càn Quét Tất Cả!
            await runStepSafe("Nhận Phúc Lợi SP", async () => {
                const spW = await claimDailyWelfareByKinds(client, configs, playerState, [SP_WELFARE_KIND]);
                if (spW && spW.playerState) playerState = spW.playerState;
                if (spW && spW.dailyWelfare) latestWelfare = spW.dailyWelfare;
                if (spW && spW.claimedCount > 0) {
                    return { note: `Nhận ${spW.claimedCount} mốc Phúc Lợi SP (SP=${playerState.sp})` };
                }
                return null;
            }, notes);
        }

        if (cfg.sweepAll) {
            await runStepSafe("Càn quét tất cả", async () => {
                const sw = await runSweepTask(client, configs, playerState, "sweep_all", ownedItems, null, {
                    autoBuySpOneByOne: true
                });
                if (sw && sw.playerState) playerState = sw.playerState;
                return { note: sw && sw.summary ? sw.summary : "Càn quét xong" };
            }, notes);
        }

        if (cfg.ninjaMission25) {
            await runStepSafe("Nhiệm vụ Ninja 25/25", async () => {
                const nm = await runNinjaMissionTask(client, configs, playerState, heros, {
                    count: 25,
                    autoRefreshGold: true,
                    autoRefreshStone: true,
                    autoBuySpOneByOne: true
                });
                if (nm && nm.playerState) playerState = nm.playerState;
                return { note: nm && nm.summary ? nm.summary : "NV Ninja xong" };
            }, notes);
        }

        if (cfg.autoClaim) {
            const c = await runClaimAllReady(client, configs, playerState, notes);
            playerState = c.playerState;
            if (c.dailyWelfare) latestWelfare = c.dailyWelfare;
        }
    }

    // =========================================================================
    // CA 2: 08:30 VN — MUA VÀNG 5/5 + BÍ KÍP 50/50 + NÂNG 3 SKILL + 1 XƯƠNG VĨ THÚ + RƯƠNG #2 + ĐT 3 VÒNG
    // =========================================================================
    else if (resolvedSlot === "gold_school_arena") {
        if (cfg.freeBronzeBox) {
            await runStepSafe("Rương đồng free", () => tryOpenOneFreeBronzeBox(client, configs), notes);
        }

        if (cfg.buyGold5) {
            await runStepSafe("Mua Vàng 5/5", async () => {
                const gSt = await client.fetchGoldBuyStatus(configs.goldBuyTiers, playerState.vipLv);
                const need = Math.max(0, 5 - (Number(gSt.boughtToday) || 0));
                if (need <= 0) {
                    console.log(`[AFK-DAILY] Đã mua đủ ${gSt.boughtToday}/5 lượt Vàng hôm nay -> Bỏ qua.`);
                    return null;
                }
                const gRes = await client.buyGoldTimes(need, configs.goldBuyTiers, playerState);
                if (gRes && gRes.playerState) playerState = gRes.playerState;
                if (gRes && gRes.bought > 0) {
                    return { note: `Mua Vàng ${gRes.bought} lượt` };
                }
                return null;
            }, notes);
        }

        if (cfg.school50) {
            await runStepSafe("Học Viện Bí Kíp 50/50", async () => {
                const doneToday = await getSchoolProgressToday(client, configs, playerState);
                const remain = Math.max(0, 50 - doneToday);
                if (remain <= 0) {
                    console.log(`[AFK-DAILY] Học Viện Bí Kíp đã đạt ${doneToday}/50 lần hôm nay -> Bỏ qua.`);
                    return null;
                }
                const sOut = await runNinjaSchoolTask(client, configs, playerState, { count: remain });
                if (sOut && sOut.playerState) playerState = sOut.playerState;
                return { note: `Bí kíp +${sOut.completed} (${doneToday + sOut.completed}/50)` };
            }, notes);
        }

        if (cfg.dailyMiscTasks) {
            await runStepSafe("Nâng 3 kỹ năng", () => runUpgradeSkill3Times(client, configs, heros, playerState), notes);
            await refreshOwnedItems();
            await runStepSafe("Vĩ thú 1 xương nhỏ", () => runFeedBeastOneSmallBone(client, configs, heros, ownedItems, playerState), notes);
            playerState = await client.fetchPlayerState();
        }

        if (cfg.arena20) {
            await runStepSafe("Đấu trường 3 vòng", async () => {
                const aRes = await runAutoArenaMultiRounds(client, heros, configs.heroMap, {
                    modes: ["normal", "limited", "kage"],
                    maxRounds: 3,
                    ...arenaOptions
                });
                playerState = await client.fetchPlayerState();
                return { note: aRes.summary };
            }, notes);
        }

        if (cfg.autoClaim) {
            const c = await runClaimAllReady(client, configs, playerState, notes);
            playerState = c.playerState;
            if (c.dailyWelfare) latestWelfare = c.dailyWelfare;
        }
    }

    // =========================================================================
    // CA 3: 10:15 VN — RƯƠNG #3 + BOSS THẾ GIỚI 5/5 + ĐT 3 VÒNG (bỏ Vòng Quay)
    // =========================================================================
    else if (resolvedSlot === "boss_lucky_arena") {
        if (cfg.freeBronzeBox) {
            await runStepSafe("Rương đồng free", () => tryOpenOneFreeBronzeBox(client, configs), notes);
        }

        if (cfg.crossBoss) {
            await runStepSafe("Boss Thế Giới 5/5", () => runCrossWorldBoss5Fights(client, heros), notes);
        }

        if (cfg.arena20) {
            await runStepSafe("Đấu trường 3 vòng", async () => {
                const aRes = await runAutoArenaMultiRounds(client, heros, configs.heroMap, {
                    modes: ["normal", "limited", "kage"],
                    maxRounds: 3,
                    ...arenaOptions
                });
                playerState = await client.fetchPlayerState();
                return { note: aRes.summary };
            }, notes);
        }

        if (cfg.autoClaim) {
            const c = await runClaimAllReady(client, configs, playerState, notes);
            playerState = c.playerState;
            if (c.dailyWelfare) latestWelfare = c.dailyWelfare;
        }
    }

    // =========================================================================
    // CA 4, 5, 6, 7, 9: RƯƠNG FREE (nếu < 5) + ĐT 3 VÒNG + NHẬN THƯỞNG
    // =========================================================================
    else if (
        resolvedSlot === "noon_sp_arena" ||
        resolvedSlot === "afternoon_arena" ||
        resolvedSlot === "mid_afternoon_arena" ||
        resolvedSlot === "evening_sp_arena" ||
        resolvedSlot === "night_sp_arena"
    ) {
        if (cfg.freeBronzeBox && resolvedSlot !== "evening_sp_arena" && resolvedSlot !== "night_sp_arena") {
            await runStepSafe("Rương đồng free", () => tryOpenOneFreeBronzeBox(client, configs), notes);
        }

        if (cfg.arena20) {
            await runStepSafe("Đấu trường 3 vòng", async () => {
                const aRes = await runAutoArenaMultiRounds(client, heros, configs.heroMap, {
                    modes: ["normal", "limited", "kage"],
                    maxRounds: 3,
                    ...arenaOptions
                });
                playerState = await client.fetchPlayerState();
                return { note: aRes.summary };
            }, notes);
        }

        // Ca 21:15 VN: vừa nhận +60 SP (21h-24h) -> xả thể lực Săn Mảnh (mục tiêu + default, không tự học thuật)
        if (resolvedSlot === "night_sp_arena" && cfg.huntFragments) {
            await runStepSafe("Săn mảnh 21:15", runAfkFragmentHunt, notes);
        }

        if (cfg.autoClaim) {
            const c = await runClaimAllReady(client, configs, playerState, notes);
            playerState = c.playerState;
            if (c.dailyWelfare) latestWelfare = c.dailyWelfare;
        }
    }

    // =========================================================================
    // CA SĂN MẢNH ĐÊM: 23:15 VN (late_night_hunt)
    // Chạy độc lập xả sạch SP còn dư (KHÔNG gọi upgradeHero -> không tự học thuật)
    // =========================================================================
    else if (resolvedSlot === "late_night_hunt") {
        if (cfg.huntFragments) {
            await runStepSafe("Săn mảnh 23:15", runAfkFragmentHunt, notes);
        }

        if (cfg.autoClaim) {
            const c = await runClaimAllReady(client, configs, playerState, notes);
            playerState = c.playerState;
            if (c.dailyWelfare) latestWelfare = c.dailyWelfare;
        }
    }

    // =========================================================================
    // CA 8: 19:15 VN — CHIẾN BANG 4 LƯỢT (ƯU TIÊN 1) -> BÙ BOSS TG (ƯU TIÊN 2) -> SĂN MẢNH (ƯU TIÊN SAU CÙNG)
    // Không đánh Đấu trường, không trùng giờ tổng kết 20:00–21:00
    // =========================================================================
    else if (resolvedSlot === "guild_war_boss") {
        if (cfg.guildWar) {
            await runStepSafe("Chiến Bang 4 lượt", () => runGuildWar4Fights(client, configs, heros), notes);
        }

        if (cfg.crossBoss) {
            await runStepSafe("Bù Boss Thế Giới", () => runCrossWorldBoss5Fights(client, heros), notes);
        }

        // Săn mảnh luôn đặt SAU CÙNG để không làm trễ Chiến Bang & Boss Thế Giới
        if (cfg.huntFragments) {
            await runStepSafe("Săn mảnh 19:15", runAfkFragmentHunt, notes);
        }

        if (cfg.autoClaim) {
            const c = await runClaimAllReady(client, configs, playerState, notes);
            playerState = c.playerState;
            if (c.dailyWelfare) latestWelfare = c.dailyWelfare;
        }
    }

    // =========================================================================
    // CA 10: 22:15 VN (10h TỐI) — TỔNG KIỂM TRA & CHỐT SỔ TOÀN BỘ MỌI THỨ
    // Nguyên tắc: KIỂM TRA TRƯỚC KHI LÀM — mục nào đã đủ trên server tự bỏ qua ngay;
    // thiếu mục nào làm bù đúng phần thiếu; thiếu thể lực khi càn quét / đánh NV / quét ải -> tự mua SP từng lượt 1!
    // (Vẫn bỏ qua Tháp Vô Tận #20 theo yêu cầu.)
    // =========================================================================
    else if (resolvedSlot === "final_sweep") {
        // 1. Nhận trước toàn bộ NV & Phúc lợi đã hoàn thành (cộng thêm SP / Thẻ / Vàng trước khi kiểm tra bù)
        if (cfg.autoClaim) {
            const c1 = await runClaimAllReady(client, configs, playerState, notes);
            playerState = c1.playerState;
            if (c1.dailyWelfare) latestWelfare = c1.dailyWelfare;
            await refreshOwnedItems();
        }

        // 2. Kiểm tra Điểm danh hàng ngày & Sự kiện web Noel (Điểm danh + Chia sẻ FB + PASS WEB)
        await runStepSafe("Kiểm tra Điểm danh", () => runDailySignIn(client), notes);
        if (cfg.noelEvent) {
            await runStepSafe("Kiểm tra Sự kiện Noel", runAfkNoelDaily, notes);
        }

        // 3. Kiểm tra Mua SP 5/5 -> nếu thiếu thì mua bù + nhận ngay Phúc Lợi SP (kind=1020)
        if (cfg.buySp5) {
            await runStepSafe("Kiểm tra Mua SP 5/5", async () => {
                const st = await client.fetchSpBuyStatus(configs.spBuyTiers, playerState.vipLv);
                const need = Math.max(0, 5 - (Number(st.boughtToday) || 0));
                if (need <= 0) {
                    console.log(`[AFK-22H] Mua SP đã đủ ${st.boughtToday}/5 -> Bỏ qua.`);
                    return null;
                }
                const bRes = await client.buyStaminaTimes(need, configs.spBuyTiers, playerState);
                if (bRes && bRes.playerState) playerState = bRes.playerState;
                return bRes && bRes.bought > 0 ? { note: `Bù mua SP ${bRes.bought} lượt (+${bRes.totalSpAdded} SP)` } : null;
            }, notes);

            await runStepSafe("Kiểm tra Phúc Lợi SP", async () => {
                const spW = await claimDailyWelfareByKinds(client, configs, playerState, [SP_WELFARE_KIND]);
                if (spW && spW.playerState) playerState = spW.playerState;
                if (spW && spW.dailyWelfare) latestWelfare = spW.dailyWelfare;
                return spW && spW.claimedCount > 0 ? { note: `Nhận ${spW.claimedCount} mốc Phúc Lợi SP (SP=${playerState.sp})` } : null;
            }, notes);
        }

        // 4. Kiểm tra Mua Vàng 5/5
        if (cfg.buyGold5) {
            await runStepSafe("Kiểm tra Mua Vàng 5/5", async () => {
                const gSt = await client.fetchGoldBuyStatus(configs.goldBuyTiers, playerState.vipLv);
                const need = Math.max(0, 5 - (Number(gSt.boughtToday) || 0));
                if (need <= 0) {
                    console.log(`[AFK-22H] Mua Vàng đã đủ ${gSt.boughtToday}/5 -> Bỏ qua.`);
                    return null;
                }
                const gRes = await client.buyGoldTimes(need, configs.goldBuyTiers, playerState);
                if (gRes && gRes.playerState) playerState = gRes.playerState;
                return gRes && gRes.bought > 0 ? { note: `Bù mua Vàng ${gRes.bought} lượt` } : null;
            }, notes);
        }

        // 5. Kiểm tra Rương Đồng miễn phí (0 Vàng, chỉ mở nếu < 5 và hết CD 10p)
        if (cfg.freeBronzeBox) {
            await runStepSafe("Kiểm tra Rương đồng free", () => tryOpenOneFreeBronzeBox(client, configs), notes);
        }

        // 6. Kiểm tra Chiếm cứ điểm #3 -> Thuê lính (#15) -> Nâng 3 kỹ năng (#7) -> 1 Xương Vĩ thú (#10)
        if (cfg.dailyMiscTasks) {
            await runStepSafe("Kiểm tra Chiếm cứ điểm", async () => {
                const occ = await runAutoOccupyBoneTreasureIf1AM(client, heros, configs.heroMap, { force: true });
                return occ && occ.occupiedCount > 0 ? { note: `Bù chiếm CĐ +${occ.occupiedCount}` } : null;
            }, notes);

            await runStepSafe("Kiểm tra Thuê lính (#15)", () => runMercenaryHireDaily(client, heros, playerState), notes);
            await runStepSafe("Kiểm tra Nâng 3 kỹ năng (#7)", () => runUpgradeSkill3Times(client, configs, heros, playerState), notes);
            await refreshOwnedItems();
            await runStepSafe("Kiểm tra Vĩ thú (#10)", () => runFeedBeastOneSmallBone(client, configs, heros, ownedItems, playerState), notes);
            playerState = await client.fetchPlayerState();
        }

        // 7. Kiểm tra Học Viện Bí Kíp 50/50 (school1 10k Vàng)
        if (cfg.school50) {
            await runStepSafe("Kiểm tra Bí Kíp 50/50", async () => {
                const doneToday = await getSchoolProgressToday(client, configs, playerState);
                const remain = Math.max(0, 50 - doneToday);
                if (remain <= 0) {
                    console.log(`[AFK-22H] Học Viện Bí Kíp đã đủ ${doneToday}/50 -> Bỏ qua.`);
                    return null;
                }
                const sOut = await runNinjaSchoolTask(client, configs, playerState, { count: remain });
                if (sOut && sOut.playerState) playerState = sOut.playerState;
                return sOut && sOut.completed > 0 ? { note: `Bù Bí kíp +${sOut.completed} (${doneToday + sOut.completed}/50)` } : null;
            }, notes);
        }

        // 8. Kiểm tra & càn quét bù tất cả khu vực còn lượt (Rừng / Thí Luyện / Vĩ Thú / Tranh Bá) — thiếu SP tự mua 1-lần-1!
        if (cfg.sweepAll) {
            await runStepSafe("Kiểm tra Càn quét tất cả", async () => {
                const sw = await runSweepTask(client, configs, playerState, "sweep_all", ownedItems, null, {
                    autoBuySpOneByOne: true
                });
                if (sw && sw.playerState) playerState = sw.playerState;
                return sw && sw.summary && !sw.summary.includes("Rừng: 0 | Thí luyện: 0 | Vĩ thú: 0 | Tranh bá: 0 quét/0 rương")
                    ? { note: `Bù ${sw.summary}` }
                    : null;
            }, notes);
        }

        // 9. Kiểm tra & làm bù Nhiệm Vụ Ninja 25/25 (Vàng -> KC) — thiếu SP tự mua 1-lần-1!
        if (cfg.ninjaMission25) {
            await runStepSafe("Kiểm tra NV Ninja 25/25", async () => {
                const nm = await runNinjaMissionTask(client, configs, playerState, heros, {
                    count: 25,
                    autoRefreshGold: true,
                    autoRefreshStone: true,
                    autoBuySpOneByOne: true
                });
                if (nm && nm.playerState) playerState = nm.playerState;
                return nm && nm.completed > 0 ? { note: `Bù NV Ninja +${nm.completed}` } : null;
            }, notes);
        }

        // 10. Kiểm tra & quét bù ải Thường (#3), Tinh Anh (#4), Anh Hùng (#5) tại chương 3★ mở cuối — thiếu SP tự mua 1-lần-1!
        if (cfg.dailyMiscTasks) {
            await runStepSafe("Kiểm tra Quét bù ải Thường/TA/AH", async () => {
                await refreshOwnedItems();
                const stOut = await sweepStoryChaptersForDailyMissions(client, configs, playerState, ownedItems, {
                    autoBuySpOneByOne: true
                });
                if (stOut && stOut.playerState) playerState = stOut.playerState;
                return stOut && stOut.note ? { note: stOut.note } : null;
            }, notes);
        }

        // 11. Kiểm tra Boss Thế Giới Liên SV 5/5 (miễn phí type=0)
        if (cfg.crossBoss) {
            await runStepSafe("Kiểm tra Boss Thế Giới 5/5", () => runCrossWorldBoss5Fights(client, heros), notes);
        }

        // 12. Kiểm tra Chiến Bang 4 lượt (nếu vẫn còn trong giờ chiến bang và còn lượt)
        if (cfg.guildWar) {
            await runStepSafe("Kiểm tra Chiến Bang", () => runGuildWar4Fights(client, configs, heros), notes);
        }

        // 13. Kiểm tra & vét Đấu Trường tới 20/20 cả 3 chế độ (tối đa 5 vòng, đủ 20/20 dừng ngay)
        if (cfg.arena20) {
            await runStepSafe("Kiểm tra & vét Đấu trường 20/20", async () => {
                const aRes = await runAutoArenaMultiRounds(client, heros, configs.heroMap, {
                    modes: ["normal", "limited", "kage"],
                    maxRounds: 5,
                    ...arenaOptions
                });
                playerState = await client.fetchPlayerState();
                return aRes && aRes.fought > 0 ? { note: aRes.summary } : null;
            }, notes);
        }

        // 14. Chốt sổ nhận sạch toàn bộ Nhiệm Vụ Hàng Ngày & Phúc Lợi Ngày còn lại!
        if (cfg.autoClaim) {
            const c2 = await runClaimAllReady(client, configs, playerState, notes);
            playerState = c2.playerState;
            if (c2.dailyWelfare) latestWelfare = c2.dailyWelfare;
        }
    }

    await sleep(250);
    const summary = `[AFK ${slotLabel}] ${notes.length > 0 ? notes.join(" | ") : "Đã hoàn tất (không có mục mới cần chạy)"}`;
    console.log(`\n[AFK-DAILY] Hoàn tất: ${summary}`);

    return {
        slot: resolvedSlot,
        slotLabel,
        playerState,
        dailyWelfare: latestWelfare,
        luckySnapshot,
        notes,
        summary
    };
}

module.exports = {
    AFK_CONFIG_PREFIX,
    AFK_DEFAULT_CONFIG,
    VALID_AFK_SLOTS,
    AFK_SLOT_LABELS,
    normalizeAfkConfig,
    parseAfkSlotFromInput,
    resolveAfkSlotByVnTime,
    runAfkDailyForAccount
};
