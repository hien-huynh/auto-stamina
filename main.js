const { MIN_SP_TO_CONTINUE, loadGameConfigs, createGameClient } = require("./core/gameClient");
const supabase = require("./core/supabaseClient");
const { runAutoOccupyBoneTreasureIf1AM, runAutoPlunderTreasureAt9AM } = require("./tasks/treasure");
const { runAutoArenaAll3 } = require("./tasks/arena");
const { runHuntTargetsAndDefaults } = require("./tasks/huntFragments");

async function runAccountSession(account, configs, sbCatalogMap) {
    const label = account.label || account.game_user || "Standalone";
    const serverId = Number(account.server_id) || 0;
    const startedAt = new Date().toISOString();

    const client = createGameClient({
        username: account.game_user,
        password: account.game_pass,
        serverId,
        nrb: configs.clientNrb
    });

    console.log(`\n==================================================`);
    console.log(`[ACCOUNT] ${label} (${account.game_user}) | Server: ${serverId || "default"}`);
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

        const { heros, lineupCsv, ownedItems, ownedEquips, herosObj, bagData } = await client.fetchHerosAndBag();
        console.log(`   -> Team Lv.${playerState.teamLv} | SP: ${playerState.sp} | Số Ninja: ${heros.length} | Đội hình quét: [${lineupCsv}]`);

        // Chiếm cứ điểm Khai thác xương nếu đúng khung giờ VN (01:00-01:59 hoặc 05:00-05:30)
        await runAutoOccupyBoneTreasureIf1AM(client, heros, configs.heroMap);

        // Cướp cứ điểm (>= 20 KC) nếu đúng khung giờ VN (03:00-03:59)
        const plunderRes = await runAutoPlunderTreasureAt9AM(client, configs, {
            playerAttr: playerState.rawAttr,
            herosObj,
            bagData
        });

        // Đánh 1 lượt cả 3 đấu trường (Thường / Giới Hạn / Lôi Đài Kage)
        const arenaRes = await runAutoArenaAll3(client, heros);

        const plunderNote = (!plunderRes.skipped) ? ` | Cướp CĐ: ${plunderRes.wins} trận (+${plunderRes.totalKC} KC)` : "";
        const arenaNote = arenaRes ? ` | Đấu trường: ${arenaRes.fought}/3 (Thắng ${arenaRes.wins})` : "";

        if (playerState.sp < MIN_SP_TO_CONTINUE) {
            console.log(`[DỪNG] Thể lực ban đầu quá thấp (${playerState.sp} < ${MIN_SP_TO_CONTINUE} SP). Kết thúc phiên của [${label}].`);
            await supabase.insertRunLog({
                account_id: account.id || null,
                account_label: label,
                server_id: serverId || null,
                started_at: startedAt,
                finished_at: new Date().toISOString(),
                sp_before: spBefore,
                sp_after: spBefore,
                collected: [],
                status: "success",
                summary: `Bỏ qua quét vì SP thấp (${spBefore} < ${MIN_SP_TO_CONTINUE})` + plunderNote + arenaNote
            });
            return;
        }

        const huntOut = await runHuntTargetsAndDefaults({
            client,
            account,
            configs,
            sbCatalogMap,
            supabase,
            playerState,
            lineupCsv,
            ownedItems,
            ownedEquips,
            collectedMap
        });
        spAfter = huntOut.spAfter;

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
            summary: (fragSum > 0 ? `Thu thập ${fragSum} mảnh/thuật` : "Hoàn tất phiên (không có mảnh mới)") + plunderNote + arenaNote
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
    console.log("0. Đang tải ConfigData.json...");
    const configs = await loadGameConfigs();

    if (supabase.hasConfig()) {
        console.log("   -> Chế độ Supabase: Đang lấy danh sách tài khoản & danh mục mảnh...");
        const [activeAccounts, sbCatalogMap] = await Promise.all([
            supabase.getActiveAccounts(),
            supabase.getFragmentCatalogMap()
        ]);

        if (activeAccounts.length === 0) {
            console.log("[SB] Không có tài khoản nào đang bật (is_active = true). Kết thúc.");
            return;
        }

        console.log(`[SB] Tìm thấy ${activeAccounts.length} tài khoản đang bật -> Chạy tuần tự...`);
        for (const acc of activeAccounts) {
            await runAccountSession(acc, configs, sbCatalogMap);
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
    }, configs, Object.create(null));
}

main().catch((err) => {
    console.error("Lỗi nghiêm trọng:", err);
    process.exit(1);
});
