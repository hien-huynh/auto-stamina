const { MIN_SP_TO_CONTINUE, sleep, loadGameConfigs, createGameClient } = require("./core/gameClient");
const supabase = require("./core/supabaseClient");
const { runAutoOccupyBoneTreasureIf1AM, runAutoPlunderTreasureAt9AM } = require("./tasks/treasure");
const { fetchArenaDailyStats, fetchArenaTop20Data, runAutoArena, runAutoArenaAll3 } = require("./tasks/arena");
const { runHuntTargetsAndDefaults } = require("./tasks/huntFragments");
const { runPriorityUpgradeHeroQueue } = require("./tasks/upgradeHero");
const { SECTION_DELAY_MS, runSweepTask, fetchDailyActivitiesStats } = require("./tasks/sweepDaily");
const { parseMissionOptions, runNinjaMissionTask } = require("./tasks/ninjaMission");
const { parseLuckyOptions, runLuckyWheelTask } = require("./tasks/luckyWheel");
const { parseSchoolOptions, runNinjaSchoolTask } = require("./tasks/ninjaSchool");
const { fetchDailyWelfare, claimDailyWelfare, claimDailyMissions, claimDailyFreeSp, tryAutoClaimDailyFreeSp } = require("./tasks/dailyWelfare");
const { AFK_CONFIG_PREFIX, normalizeAfkConfig, parseAfkSlotFromInput, runAfkDailyForAccount } = require("./tasks/afkDaily");
const { NOEL_STATUS_PREFIX, parseNoelOptions, runNoelEventTask } = require("./tasks/noelEvent");
const { runClonePumpBeforeFight, runOwnerCollectAndRehire } = require("./tasks/guildHire");

function formatArenaStatsNote(arenaStats, modes = ["normal", "limited", "kage"]) {
    if (!arenaStats || !Array.isArray(modes) || modes.length === 0) return "";
    const labels = { normal: "Thường", limited: "Giới hạn", kage: "Kage" };
    const parts = [];
    for (const m of modes) {
        const key = String(m).trim().toLowerCase();
        if (!labels[key] || !arenaStats[key]) continue;
        parts.push(`${labels[key]} (${Number(arenaStats[key].total) || 0}/20)`);
    }
    return parts.length > 0 ? ` | ${parts.join(", ")}` : "";
}

function buildHerosSnapshot(heros, ownedItems = {}, ownedEquips = {}, heroLevelMap = {}) {
    const compactItems = Object.create(null);
    for (const k of Object.keys(ownedItems || {})) {
        const amt = Number(ownedItems[k]) || 0;
        if (amt > 0) compactItems[k] = amt;
    }
    const compactEquips = Object.create(null);
    for (const k of Object.keys(ownedEquips || {})) {
        const amt = Number(ownedEquips[k]) || 0;
        if (amt > 0) compactEquips[k] = amt;
    }
    const list = (Array.isArray(heros) ? heros : []).map((h) => {
        const lv = Number(h.lv || h.level) || 1;
        return {
            id: Number(h.hero_id || h.id) || 0,
            lv,
            exp: Number(h.exp) || 0,
            maxExp: Number(heroLevelMap && heroLevelMap[lv]) || 0,
            q: Number(h.quality) || 1,
            eq: [
                Number(h.equip_1) ? 1 : 0,
                Number(h.equip_2) ? 1 : 0,
                Number(h.equip_3) ? 1 : 0,
                Number(h.equip_4) ? 1 : 0,
                Number(h.equip_5) ? 1 : 0,
                Number(h.equip_6) ? 1 : 0
            ]
        };
    }).filter((x) => x.id > 0);

    return {
        heros: list,
        items: compactItems,
        equips: compactEquips,
        updated_at: new Date().toISOString()
    };
}

async function syncAccountSnapshot(client, account, configs, playerState, spBuyStatus = null, includeFullStats = false, prefetchedDailyWelfare = null, prefetchedGoldStatus = null, herosSnapshot = null, herosList = null, extraBattleData = null) {
    if (!supabase.hasConfig() || !account || !account.id) {
        return { spBuyStatus, goldBuyStatus: prefetchedGoldStatus, arenaStats: null, dailyWelfare: prefetchedDailyWelfare };
    }
    const status = spBuyStatus || await client.fetchSpBuyStatus(configs.spBuyTiers, playerState.vipLv);
    const goldStatus = prefetchedGoldStatus || await client.fetchGoldBuyStatus(configs.goldBuyTiers, playerState.vipLv);
    const lvCfg = (configs && configs.levelMap && configs.levelMap[playerState.teamLv]) || null;
    const payload = {
        last_sp: playerState.sp,
        last_sp_max: lvCfg ? lvCfg.initSp : 0,
        last_team_lv: playerState.teamLv,
        last_team_exp: Number(playerState.teamExp) || 0,
        last_team_max_exp: lvCfg ? lvCfg.upgExp : 0,
        last_stone: playerState.stone,
        last_gold: playerState.gold,
        last_vip_lv: playerState.vipLv,
        last_sp_bought: status.boughtToday,
        last_sp_max_buy: status.maxBuy,
        last_gold_bought: goldStatus.boughtToday,
        last_gold_max_buy: goldStatus.maxBuy
    };
    let arenaStats = null;
    let dailyWelfare = prefetchedDailyWelfare;
    if (includeFullStats) {
        arenaStats = await fetchArenaDailyStats(client);
        const activitiesStats = await fetchDailyActivitiesStats(client, configs, playerState);
        if (arenaStats && activitiesStats) {
            arenaStats.activities = activitiesStats;
        }
        payload.last_arena_stats = arenaStats;
        if (!dailyWelfare) {
            dailyWelfare = await fetchDailyWelfare(client, configs, playerState);
        }
        payload.last_daily_events = dailyWelfare;
        const top20Pack = await fetchArenaTop20Data(client, herosList || [], playerState, extraBattleData);
        if (top20Pack) {
            payload.last_arena_top20 = top20Pack.summaryTop20;
            if (top20Pack.battleState) {
                payload.last_battle_state = top20Pack.battleState;
            }
            const addAccId = (rows) => rows.map((r) => ({ account_id: account.id, ...r }));
            if (top20Pack.normalEntries.length > 0) {
                await supabase.replaceArenaTop20Entries(account.id, "normal", addAccId(top20Pack.normalEntries));
            }
            if (top20Pack.limitedEntries.length > 0) {
                await supabase.replaceArenaTop20Entries(account.id, "limited", addAccId(top20Pack.limitedEntries));
            }
        }
    } else if (dailyWelfare) {
        payload.last_daily_events = dailyWelfare;
    }
    if (herosSnapshot) {
        payload.last_heros = herosSnapshot;
    }
    await supabase.updateAccountSnapshot(account.id, payload);
    return { spBuyStatus: status, goldBuyStatus: goldStatus, arenaStats, dailyWelfare };
}

async function runAccountSession(account, configs, sbCatalogMap, runOpts = {}) {
    const label = account.label || account.game_user || "Standalone";
    const serverId = Number(account.server_id) || 0;
    const startedAt = new Date().toISOString();
    const runMode = String(runOpts.mode || "normal").trim().toLowerCase();
    const buySpCount = Math.max(0, Number(runOpts.buySpCount) || 0);
    const buyGoldCount = Math.max(0, Number(runOpts.buyGoldCount) || 0);
    const dailyEventIds = String(runOpts.dailyEventIds || "")
        .split(",")
        .map((x) => Number(x.trim()))
        .filter((n) => n > 0);
    const dailyMissionIds = String(runOpts.dailyEventIds || "")
        .split(",")
        .map((x) => x.trim())
        .filter((s) => s !== "" && !Number.isNaN(Number(s)))
        .map((s) => Number(s))
        .filter((n) => Number.isInteger(n) && n >= 0);

    const client = createGameClient({
        username: account.game_user,
        password: account.game_pass,
        serverId,
        nrb: configs.clientNrb
    });

    console.log(`\n==================================================`);
    console.log(`[ACCOUNT] ${label} (${account.game_user}) | Server: ${serverId || "default"} | Mode: ${runMode}${buySpCount > 0 ? ` | BuySP: ${buySpCount}` : ""}`);
    console.log(`==================================================`);

    let spBefore = null;
    let spAfter = null;
    const collectedMap = Object.create(null);

    try {
        await client.login();

        console.log("3. Đang đồng bộ dữ liệu nhân vật & túi đồ...");
        let playerState = await client.fetchPlayerState();
        spBefore = playerState.sp;
        spAfter = playerState.sp;

        const initBag = await client.fetchHerosAndBag();
        let heros = initBag.heros;
        let herosObj = initBag.herosObj;
        const { lineupCsv, ownedItems, ownedEquips, bagData } = initBag;
        const getHerosSnap = () => buildHerosSnapshot(heros, ownedItems, ownedEquips, configs.heroLevelMap);
        const getBattleData = () => ({ playerAttr: playerState.rawAttr, herosObj, bagData });
        const refreshLatestHeros = async () => {
            try {
                const hRes = await client.postRpc("GetHeros", []);
                if (hRes.ok && hRes.data && hRes.data.heros) {
                    const fresh = Object.values(hRes.data.heros)
                        .filter(Boolean)
                        .sort((a, b) => {
                            const lvDiff = (Number(b.lv) || 0) - (Number(a.lv) || 0);
                            if (lvDiff !== 0) return lvDiff;
                            const qDiff = (Number(b.quality) || 0) - (Number(a.quality) || 0);
                            if (qDiff !== 0) return qDiff;
                            return (Number(b.exp) || 0) - (Number(a.exp) || 0);
                        });
                    if (fresh.length > 0) {
                        heros = fresh;
                        herosObj = hRes.data.heros;
                    }
                }
            } catch (_e) {}
        };
        const initSync = await syncAccountSnapshot(client, account, configs, playerState, null, runMode === "check_sp", null, null, getHerosSnap(), heros, getBattleData());
        let spBuyStatus = initSync.spBuyStatus;
        let goldBuyStatus = initSync.goldBuyStatus;
        let arenaStats = initSync.arenaStats;
        let dailyWelfare = initSync.dailyWelfare;
        console.log(`   -> Team Lv.${playerState.teamLv} | VIP.${playerState.vipLv} | SP: ${playerState.sp} | Vàng: ${playerState.gold.toLocaleString("vi-VN")} | KC: ${playerState.stone} | Mua SP: ${spBuyStatus ? `${spBuyStatus.boughtToday}/${spBuyStatus.maxBuy}` : "?"} | Mua Vàng: ${goldBuyStatus ? `${goldBuyStatus.boughtToday}/${goldBuyStatus.maxBuy}` : "?"}`);

        // Chế độ chỉ Kiểm tra SP + Vàng + đồng bộ số mảnh hiện có + Đấu Trường + Phúc Lợi Ngày lên Website
        if (runMode === "check_sp") {
            if (supabase.hasConfig() && account.id) {
                const targetList = await supabase.getHuntTargets(account.id);
                for (const t of targetList) {
                    const realOwned = ownedItems[Number(t.fragment_id)] || 0;
                    if (realOwned !== Number(t.current_qty)) {
                        await supabase.updateTargetQty(t.id, realOwned);
                    }
                }
            }
            const arenaLog = arenaStats
                ? ` | ĐT: Thường (${arenaStats.normal.total}/20), GH (${arenaStats.limited.total}/20), Kage (${arenaStats.kage.total}/20)`
                : "";
            const dailyLog = dailyWelfare
                ? ` | Phúc lợi ngày: ${dailyWelfare.claimable_count} mốc có thể nhận`
                : "";
            const missionLog = (dailyWelfare && dailyWelfare.daily_missions)
                ? ` | Nhiệm vụ ngày: ${dailyWelfare.daily_missions.claimable_count} có thể nhận`
                : "";
            console.log(`[CHECK-ONLY] Hoàn tất kiểm tra [${label}]: ${playerState.sp} SP | ${playerState.gold.toLocaleString("vi-VN")} Vàng | ${playerState.stone} KC${arenaLog}${dailyLog}${missionLog}.`);
            return;
        }

        // Chế độ Mua Vàng (BuyGoods2([2001])) từ Website
        if (runMode === "buy_gold") {
            const reqGoldTimes = Math.max(1, buyGoldCount || 1);
            const gRes = await client.buyGoldTimes(reqGoldTimes, configs.goldBuyTiers, playerState);
            if (gRes.playerState) playerState = gRes.playerState;
            spAfter = playerState.sp;
            await syncAccountSnapshot(client, account, configs, playerState, spBuyStatus, true, null, gRes.goldBuyStatus);
            const summary = `Mua Vàng: ${gRes.bought} lượt (+${gRes.totalGoldAdded.toLocaleString("vi-VN")} Vàng, -${gRes.totalKcSpent.toLocaleString("vi-VN")} KC)`;
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary
            });
            console.log(`\n=== HOÀN TẤT MUA VÀNG CỦA [${label}]: ${summary} ===`);
            return;
        }

        // Chế độ Nhận Thể Lực miễn phí từ Nhiệm Vụ Hàng Ngày (12h–14h / 18h–20h / 21h–24h)
        if (runMode === "claim_free_sp") {
            const fOut = await claimDailyFreeSp(client, configs, playerState);
            if (fOut.playerState) playerState = fOut.playerState;
            spAfter = playerState.sp;
            await syncAccountSnapshot(client, account, configs, playerState, null, true, fOut.dailyWelfare);
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: fOut.summary
            });
            console.log(`\n=== HOÀN TẤT NHẬN SP MIỄN PHÍ CỦA [${label}]: ${fOut.summary} ===`);
            return;
        }

        // Chế độ Nhận thưởng Hoạt động -> Phúc Lợi Ngày (toàn bộ hoặc theo danh sách ID đã chọn)
        if (runMode === "claim_daily") {
            const cOut = await claimDailyWelfare(client, configs, playerState, dailyEventIds.length > 0 ? dailyEventIds : null);
            if (cOut.playerState) playerState = cOut.playerState;
            spAfter = playerState.sp;
            await syncAccountSnapshot(client, account, configs, playerState, null, true, cOut.dailyWelfare);
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: cOut.summary
            });
            console.log(`\n=== HOÀN TẤT NHẬN PHÚC LỢI NGÀY CỦA [${label}]: ${cOut.summary} ===`);
            return;
        }

        // Chế độ Nhận thưởng Nhiệm Vụ Hàng Ngày (DailyTaskAward — toàn bộ hoặc theo danh sách task_type đã chọn)
        if (runMode === "claim_daily_missions") {
            const mOut = await claimDailyMissions(client, configs, playerState, dailyMissionIds.length > 0 ? dailyMissionIds : null);
            if (mOut.playerState) playerState = mOut.playerState;
            spAfter = playerState.sp;
            await syncAccountSnapshot(client, account, configs, playerState, null, true, mOut.dailyWelfare);
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: mOut.summary
            });
            console.log(`\n=== HOÀN TẤT NHẬN NHIỆM VỤ HÀNG NGÀY CỦA [${label}]: ${mOut.summary} ===`);
            return;
        }

        // Chế độ Sự Kiện Web Noel (Điểm danh +1 lượt / Chia sẻ FB +1 lượt / PASS WEB / Quay 1 hoặc 10 lượt / Đồng bộ)
        if (runMode === "noel_event") {
            const nOpts = parseNoelOptions(runOpts.sweepTasks);
            const nOut = await runNoelEventTask({
                account,
                configs,
                playerState,
                action: nOpts.action
            });
            if (nOut && nOut.snapshot && account && account.id) {
                await supabase.upsertAppSetting(`${NOEL_STATUS_PREFIX}${account.id}`, nOut.snapshot);
            }
            if (account && account.id) {
                await supabase.updateAccountSnapshot(account.id, { last_sp: playerState.sp });
            }
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: playerState.sp,
                collected: [],
                status: nOut && nOut.ok ? "success" : "error",
                summary: (nOut && nOut.summary) || "Sự kiện Noel: Lỗi không xác định"
            });
            console.log(`\n=== HOÀN TẤT SỰ KIỆN NOEL (${nOpts.action}) CỦA [${label}]: ${nOut && nOut.summary} ===`);
            return;
        }

        // Chế độ Tự động hoàn thành nhiệm vụ hàng ngày (AFK Full Daily — 12 ca theo giờ VN)
        if (runMode === "afk_daily") {
            const slotName = parseAfkSlotFromInput(runOpts.afkSlot, runOpts.sweepTasks);
            const cfgMap = (runOpts.afkConfigMap && typeof runOpts.afkConfigMap === "object") ? runOpts.afkConfigMap : {};
            const accAfkCfg = normalizeAfkConfig(account && account.id ? cfgMap[`${AFK_CONFIG_PREFIX}${account.id}`] : null);
            const afkOut = await runAfkDailyForAccount({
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
                collectedMap,
                afkConfig: accAfkCfg,
                slot: slotName
            });
            playerState = afkOut.playerState || playerState;
            spAfter = playerState.sp;
            if (afkOut.luckySnapshot && account && account.id) {
                await supabase.updateAccountSnapshot(account.id, {
                    last_lucky_spin: afkOut.luckySnapshot
                });
            }
            await refreshLatestHeros();
            await syncAccountSnapshot(client, account, configs, playerState, null, true, afkOut.dailyWelfare || null, null, getHerosSnap(), heros, getBattleData());
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: Object.values(collectedMap),
                status: "success",
                summary: afkOut.summary
            });
            console.log(`\n=== HOÀN TẤT AFK DAILY (${afkOut.slot}) CỦA [${label}] ===`);
            return;
        }

        // Chế độ Bơm Vàng lính thuê Guild (Acc Clone: gọi BeforeFight 0 SP)
        if (runMode === "guild_pump_clone") {
            const pumpOut = await runClonePumpBeforeFight({
                client,
                account,
                configs,
                supabase,
                playerState,
                lineupCsv
            });
            playerState = pumpOut.playerState || playerState;
            spAfter = playerState.sp;
            await syncAccountSnapshot(client, account, configs, playerState, null, false, null, null, null, heros, null);
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: pumpOut.summary
            });
            console.log(`\n=== HOÀN TẤT BƠM VÀNG GUILD CỦA [${label}]: ${pumpOut.summary} ===`);
            return;
        }

        // Chế độ Thu Vàng & đặt lại lính Guild (Acc Chủ: hỗ trợ Smart Wait <= 4 phút nếu sắp đủ 30p)
        if (runMode === "guild_collect_owner") {
            const collectOut = await runOwnerCollectAndRehire({
                client,
                configs,
                playerState
            });
            playerState = collectOut.playerState || playerState;
            spAfter = playerState.sp;
            await syncAccountSnapshot(client, account, configs, playerState, null, false, null, null, null, heros, null);
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: collectOut.summary
            });
            console.log(`\n=== HOÀN TẤT THU VÀNG LÍNH GUILD CỦA [${label}]: ${collectOut.summary} ===`);
            return;
        }

        // Tự động nhận SP miễn phí (12h-14h / 18h-20h / 21h-24h) trước khi đi săn mảnh / càn quét / đấu trường
        let freeSpNote = "";
        let autoClaimedFreeSp = false;
        if (runMode !== "buy_sp_only") {
            const autoSpRes = await tryAutoClaimDailyFreeSp(client, configs, playerState);
            if (autoSpRes.claimed) {
                autoClaimedFreeSp = true;
                if (autoSpRes.playerState) playerState = autoSpRes.playerState;
                spAfter = playerState.sp;
                freeSpNote = autoSpRes.note || "";
            }
        }

        // Chế độ chạy các mục đã chọn từ tab Càn Quét (kết hợp tùy ý Rừng / Thí luyện / Vĩ thú / Tranh bá / từng Đấu trường)
        if (runMode === "custom_tasks") {
            const rawKeys = String(runOpts.sweepTasks || "")
                .split(",")
                .map((s) => s.trim().toLowerCase())
                .filter(Boolean);
            const sweepKeys = rawKeys.filter((k) => ["san_bat", "thi_luyen", "vi_thu", "tranh_ba"].includes(k));
            const arenaModes = [];
            if (rawKeys.includes("arena")) {
                arenaModes.push("normal", "limited", "kage");
            } else {
                if (rawKeys.includes("arena_normal")) arenaModes.push("normal");
                if (rawKeys.includes("arena_limited")) arenaModes.push("limited");
                if (rawKeys.includes("arena_kage")) arenaModes.push("kage");
            }
            const summaryParts = [];
            let stoppedByNoTickets = false;

            if (sweepKeys.length > 0) {
                const sweepOut = await runSweepTask(client, configs, playerState, "sweep_custom", ownedItems, sweepKeys);
                playerState = sweepOut.playerState || playerState;
                stoppedByNoTickets = Boolean(sweepOut.outOfTickets);
                summaryParts.push(sweepOut.summary);
            }

            if (arenaModes.length > 0 && !stoppedByNoTickets) {
                if (sweepKeys.length > 0) {
                    console.log(`[CUSTOM-TASKS] Nghỉ ${SECTION_DELAY_MS / 1000}s trước khi chuyển sang Đấu Trường...`);
                    await sleep(SECTION_DELAY_MS);
                }
                const arenaRes = await runAutoArena(client, heros, configs.heroMap, arenaModes);
                playerState = await client.fetchPlayerState();
                summaryParts.push(arenaRes.summary);
            }

            spAfter = playerState.sp;
            await refreshLatestHeros();
            const endSync = await syncAccountSnapshot(client, account, configs, playerState, null, true, null, null, getHerosSnap(), heros, getBattleData());
            const arenaCountNote = formatArenaStatsNote(endSync.arenaStats, arenaModes);
            const finalSummary = (summaryParts.join(" | ") || "Không có mục nào được chọn") + freeSpNote + arenaCountNote;
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: finalSummary
            });
            console.log(`\n=== HOÀN TẤT MỤC ĐÃ CHỌN CỦA [${label}]: ${finalSummary} ===`);
            return;
        }

        // Chế độ Đánh Đấu Trường riêng lẻ hoặc cả 3 (arena_all / arena_normal / arena_limited / arena_kage)
        if (runMode === "arena_all" || runMode === "arena_normal" || runMode === "arena_limited" || runMode === "arena_kage") {
            const modes = runMode === "arena_all"
                ? ["normal", "limited", "kage"]
                : [runMode.replace("arena_", "")];
            const arenaRes = await runAutoArena(client, heros, configs.heroMap, modes);
            playerState = await client.fetchPlayerState();
            spAfter = playerState.sp;
            await refreshLatestHeros();
            const endSync = await syncAccountSnapshot(client, account, configs, playerState, null, true, null, null, getHerosSnap(), heros, getBattleData());
            const arenaCountNote = formatArenaStatsNote(endSync.arenaStats, modes);
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: arenaRes.summary + freeSpNote + arenaCountNote
            });
            console.log(`\n=== HOÀN TẤT ĐẤU TRƯỜNG CỦA [${label}]: ${arenaRes.summary}${arenaCountNote} ===`);
            return;
        }

        // Chế độ Vòng Quay May Mắn (Rung Cây ID=9002, tab=2, 30 lượt/ngày, delay 1s)
        if (runMode === "lucky_wheel") {
            const lOpts = parseLuckyOptions(runOpts.sweepTasks);
            const lOut = await runLuckyWheelTask(client, configs, playerState, account, lOpts);
            playerState = lOut.playerState || playerState;
            spAfter = playerState.sp;
            await supabase.updateAccountSnapshot(account.id, {
                last_sp: playerState.sp,
                last_gold: playerState.gold,
                last_stone: playerState.stone,
                last_lucky_spin: lOut.luckySnapshot
            });
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: lOut.summary + freeSpNote
            });
            console.log(`\n=== HOÀN TẤT VÒNG QUAY CỦA [${label}]: ${lOut.summary} ===`);
            return;
        }

        // Chế độ Học Viện Bí Kíp Ninja (school1 — Giáo trình cơ bản 10.000 Vàng/lần, mặc định 50 lần)
        if (runMode === "ninja_school") {
            const sOpts = parseSchoolOptions(runOpts.sweepTasks);
            const sOut = await runNinjaSchoolTask(client, configs, playerState, sOpts);
            playerState = sOut.playerState || playerState;
            spAfter = playerState.sp;
            await syncAccountSnapshot(client, account, configs, playerState, null, true);
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: sOut.summary + freeSpNote
            });
            console.log(`\n=== HOÀN TẤT HỌC VIỆN BÍ KÍP CỦA [${label}]: ${sOut.summary} ===`);
            return;
        }

        // Chế độ Nhiệm Vụ Ninja (chỉ vượt ải A/S, tùy chọn làm mới Vàng/KC & số ải 1..25)
        if (runMode === "ninja_mission") {
            const mOpts = parseMissionOptions(runOpts.sweepTasks);
            const mOut = await runNinjaMissionTask(client, configs, playerState, heros, mOpts);
            playerState = mOut.playerState || playerState;
            spAfter = playerState.sp;
            await refreshLatestHeros();
            await syncAccountSnapshot(client, account, configs, playerState, null, true, null, null, getHerosSnap(), heros, getBattleData());
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: mOut.summary + freeSpNote
            });
            console.log(`\n=== HOÀN TẤT NHIỆM VỤ NINJA CỦA [${label}]: ${mOut.summary} ===`);
            return;
        }

        // Chế độ Càn quét hàng ngày (Rừng săn bắt / Thí luyện / Vĩ thú / Tranh bá / Tất cả)
        if (runMode.startsWith("sweep_")) {
            const sweepOut = await runSweepTask(client, configs, playerState, runMode, ownedItems);
            playerState = sweepOut.playerState || playerState;
            spAfter = playerState.sp;
            await refreshLatestHeros();
            await syncAccountSnapshot(client, account, configs, playerState, null, true, null, null, getHerosSnap(), heros, getBattleData());
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spAfter,
                collected: [],
                status: "success",
                summary: sweepOut.summary + freeSpNote
            });
            console.log(`\n=== HOÀN TẤT CÀN QUÉT CỦA [${label}]: ${sweepOut.summary} ===`);
            return;
        }

        // Mua thêm Thể Lực nếu được yêu cầu từ Website
        let buySpNote = "";
        if (buySpCount > 0) {
            const buyRes = await client.buyStaminaTimes(buySpCount, configs.spBuyTiers, playerState);
            if (buyRes.playerState) playerState = buyRes.playerState;
            spAfter = playerState.sp;
            if (buyRes.spBuyStatus) spBuyStatus = buyRes.spBuyStatus;
            await syncAccountSnapshot(client, account, configs, playerState, spBuyStatus);
            buySpNote = ` | Mua SP: ${buyRes.bought} lượt (+${buyRes.totalSpAdded} SP, -${buyRes.totalKcSpent} KC)`;

            if (runMode === "buy_sp_only") {
                await supabase.insertRunLog({
                    account_id: account.id || null,
                    account_label: label,
                    server_id: serverId || null,
                    started_at: startedAt,
                    finished_at: new Date().toISOString(),
                    sp_before: spBefore,
                    sp_after: playerState.sp,
                    collected: [],
                    status: "success",
                    summary: `Chỉ mua Thể Lực:${buySpNote.replace(" | ", " ")}`
                });
                return;
            }
        }

        // Chiếm cứ điểm Khai thác xương & Cướp cứ điểm & Đấu trường chỉ chạy ở mode 'normal' (cronjob), không chạy ở 'hunt_only'
        let plunderNote = "";
        let arenaNote = "";
        let includeArenaStatsInSummary = false;

        if (runMode !== "hunt_only") {
            // Chiếm cứ điểm Khai thác xương nếu đúng khung giờ VN (01:00-01:59 hoặc 05:00-05:30)
            await runAutoOccupyBoneTreasureIf1AM(client, heros, configs.heroMap);

            // Cướp cứ điểm (>= 20 KC) nếu đúng khung giờ VN (03:00-03:59)
            const plunderRes = await runAutoPlunderTreasureAt9AM(client, configs, {
                playerAttr: playerState.rawAttr,
                herosObj,
                bagData
            });

            // Đánh 1 lượt cả 3 đấu trường (Thường / Giới Hạn / Lôi Đài Kage)
            const arenaRes = await runAutoArenaAll3(client, heros, configs.heroMap);

            plunderNote = (!plunderRes.skipped) ? ` | Cướp CĐ: ${plunderRes.wins} trận (+${plunderRes.totalKC} KC)` : "";
            arenaNote = arenaRes ? ` | Đấu trường: ${arenaRes.fought}/3 (Thắng ${arenaRes.wins})` : "";
            includeArenaStatsInSummary = true;
        }

        const hasUpgradeQueue = Array.isArray(account && account.upgrade_hero_queue) && account.upgrade_hero_queue.some((x) => Number(x && x.steps) > 0);
        if (playerState.sp < MIN_SP_TO_CONTINUE && !hasUpgradeQueue) {
            console.log(`[DỪNG] Thể lực ban đầu quá thấp (${playerState.sp} < ${MIN_SP_TO_CONTINUE} SP). Kết thúc phiên của [${label}].`);
            const endSync = await syncAccountSnapshot(client, account, configs, playerState, spBuyStatus, includeArenaStatsInSummary || autoClaimedFreeSp, null, null, null, heros, getBattleData());
            const arenaCountsNote = includeArenaStatsInSummary ? formatArenaStatsNote(endSync.arenaStats, ["normal", "limited", "kage"]) : "";
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: playerState.sp,
                collected: [],
                status: "success",
                summary: `Bỏ qua quét vì SP thấp (${playerState.sp} < ${MIN_SP_TO_CONTINUE})` + freeSpNote + buySpNote + plunderNote + arenaNote + arenaCountsNote
            });
            return;
        }

        // Luồng ưu tiên Tăng Bậc Ninja trước khi săn mảnh mục tiêu / mảnh mặc định
        let upgradeNote = "";
        if (hasUpgradeQueue) {
            const upgOut = await runPriorityUpgradeHeroQueue({
                client,
                account,
                configs,
                supabase,
                playerState,
                heros,
                lineupCsv,
                ownedItems,
                ownedEquips,
                collectedMap
            });
            playerState = upgOut.playerState || playerState;
            spAfter = upgOut.spAfter;
            upgradeNote = upgOut.summary || "";
            await refreshLatestHeros();
        }

        if (playerState.sp >= MIN_SP_TO_CONTINUE) {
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
            playerState = huntOut.playerState || playerState;
            spAfter = huntOut.spAfter;
        }

        await refreshLatestHeros();
        const endSync = await syncAccountSnapshot(client, account, configs, playerState, null, includeArenaStatsInSummary || autoClaimedFreeSp, null, null, getHerosSnap(), heros, getBattleData());
        const arenaCountsNote = includeArenaStatsInSummary ? formatArenaStatsNote(endSync.arenaStats, ["normal", "limited", "kage"]) : "";

        const collectedArr = Object.values(collectedMap);
        const fragSum = collectedArr.reduce((s, x) => s + x.gained, 0);
        await supabase.insertRunLog({
            account_id: account.id || null,
            account_label: label,
            server_id: serverId || null,
            started_at: startedAt,
            finished_at: new Date().toISOString(),
            sp_before: spBefore,
            sp_after: spAfter,
            collected: collectedArr,
            status: "success",
            summary: (fragSum > 0 ? `Thu thập ${fragSum} mảnh/thuật` : (upgradeNote ? "Hoàn tất tăng bậc" : "Hoàn tất phiên (không có mảnh mới)")) + upgradeNote + freeSpNote + buySpNote + plunderNote + arenaNote + arenaCountsNote
        });
        console.log(`\n=== HOÀN TẤT PHIÊN CỦA [${label}] ===`);
    } catch (err) {
        console.error(`[LỖI PHIÊN] [${label}]:`, err.message);
        await supabase.insertRunLog({
            account_id: account.id || null,
            account_label: label,
            server_id: serverId || null,
            started_at: startedAt,
            finished_at: new Date().toISOString(),
            sp_before: spBefore,
            sp_after: spAfter,
            collected: Object.values(collectedMap),
            status: "error",
            summary: String(err.message || "Lỗi không xác định")
        });
    }
}

async function main() {
    const runOpts = {
        mode: (process.env.RUN_MODE || "normal").trim().toLowerCase(),
        targetAccountId: (process.env.TARGET_ACCOUNT_ID || "").trim(),
        ownerId: (process.env.OWNER_ID || "").trim(),
        buySpCount: Math.max(0, Number(process.env.BUY_SP_COUNT) || 0),
        buyGoldCount: Math.max(0, Number(process.env.BUY_GOLD_COUNT) || 0),
        dailyEventIds: (process.env.DAILY_EVENT_IDS || "").trim(),
        sweepTasks: (process.env.SWEEP_TASKS || "").trim().toLowerCase(),
        afkSlot: (process.env.AFK_SLOT || "").trim().toLowerCase(),
        afkConfigMap: Object.create(null)
    };

    // Nếu chạy lịch AFK Full Daily mà không chỉ định đích danh tài khoản -> kiểm tra sớm app_settings để thoát nhanh khi chưa có acc nào bật
    if (runOpts.mode === "afk_daily" && supabase.hasConfig()) {
        runOpts.afkConfigMap = await supabase.getAppSettingsByPrefix(AFK_CONFIG_PREFIX);
        if (!runOpts.targetAccountId) {
            const enabledKeys = Object.keys(runOpts.afkConfigMap).filter((k) => {
                const v = runOpts.afkConfigMap[k];
                return Boolean(v && typeof v === "object" && v.enabled === true);
            });
            if (enabledKeys.length === 0) {
                console.log("[AFK-DAILY] Không có tài khoản nào đang bật \"Tự động hoàn thành nhiệm vụ hàng ngày\" -> Thoát nhanh.");
                return;
            }
        }
    }

    console.log("0. Đang tải ConfigData.json...");
    const configs = await loadGameConfigs();

    if (supabase.hasConfig()) {
        console.log("   -> Chế độ Supabase: Đang lấy danh sách tài khoản & danh mục mảnh...");
        const sbCatalogMap = await supabase.getFragmentCatalogMap();

        if (runOpts.targetAccountId) {
            const oneAcc = await supabase.getAccountById(runOpts.targetAccountId);
            if (!oneAcc) {
                throw new Error(`Không tìm thấy tài khoản ID=${runOpts.targetAccountId} trên Supabase.`);
            }
            console.log(`[SB] Chạy đích danh tài khoản [${oneAcc.label}] (Mode=${runOpts.mode}, BuySP=${runOpts.buySpCount})...`);
            await runAccountSession(oneAcc, configs, sbCatalogMap, runOpts);
            return;
        }

        let activeAccounts = await supabase.getActiveAccounts(runOpts.ownerId);
        if (runOpts.mode === "afk_daily") {
            activeAccounts = activeAccounts.filter((acc) => {
                const cfg = runOpts.afkConfigMap[`${AFK_CONFIG_PREFIX}${acc.id}`];
                return Boolean(cfg && cfg.enabled === true);
            });
            if (activeAccounts.length === 0) {
                console.log("[AFK-DAILY] Không có tài khoản hoạt động (is_active=true) nào đang bật AFK Full Daily -> Kết thúc.");
                return;
            }
        }

        if (activeAccounts.length === 0) {
            console.log(`[SB] Không có tài khoản nào đang bật${runOpts.ownerId ? ` cho owner=${runOpts.ownerId}` : ""} (is_active = true). Kết thúc.`);
            return;
        }

        console.log(`[SB] Tìm thấy ${activeAccounts.length} tài khoản đang bật -> Chạy tuần tự...`);
        for (const acc of activeAccounts) {
            await runAccountSession(acc, configs, sbCatalogMap, runOpts);
        }
        return;
    }

    const user = process.env.GAME_USER;
    const pass = process.env.GAME_PASS;
    if (!user || !pass) {
        throw new Error("Thiếu SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY hoặc GAME_USER/GAME_PASS.");
    }
    await runAccountSession({
        id: null,
        label: user,
        game_user: user,
        game_pass: pass,
        server_id: null
    }, configs, Object.create(null), runOpts);
}

main().catch((err) => {
    console.error("Lỗi nghiêm trọng:", err);
    process.exit(1);
});
