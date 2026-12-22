const { sleep, getVietnamTimeInfo } = require("../core/gameClient");

const TREASURE_TYPE_BONE = 3; // MineralData.HOLD_LIN = 3 (Khai thác xương)
const TREASURE_MAX_SLOTS = 3;

async function runAutoOccupyBoneTreasureIf1AM(client, sortedHeros, heroMap) {
    const vnTime = getVietnamTimeInfo();
    const forceRun = process.env.FORCE_TREASURE === "1";
    const is1AmWindow = vnTime.hour === 1;
    const is5AmWindow = vnTime.hour === 5 && vnTime.minute <= 30;

    if (!is1AmWindow && !is5AmWindow && !forceRun) {
        console.log(`[CU-DIEM] Giờ VN hiện tại: ${vnTime.formatted} (không phải khung 01:00-01:59 hoặc 05:00-05:30) -> Bỏ qua kiểm tra chiếm cứ điểm.`);
        return;
    }

    console.log(`\n[CU-DIEM] Giờ VN hiện tại: ${vnTime.formatted}${forceRun ? " (FORCE_TREASURE=1)" : ""} -> Đang kiểm tra cứ điểm...`);
    let tRes = await client.postRpc("PlayerTreasure", []);
    if (!tRes.ok || !tRes.data) {
        console.log(`[CU-DIEM] Lỗi PlayerTreasure: ${tRes.error || "không có dữ liệu"}`);
        return;
    }

    let treasures = Array.isArray(tRes.data.treasures) ? tRes.data.treasures : [];

    // Kiểm tra & nhận thưởng các cứ điểm đã hoàn thành (can_pick === 1) trước khi chiếm mới
    const claimable = treasures.filter((tr) => tr && Number(tr.can_pick) === 1 && tr.id);
    if (claimable.length > 0) {
        console.log(`[CU-DIEM] Phát hiện ${claimable.length} cứ điểm đã xong chờ nhận thưởng -> Tiến hành nhận thưởng...`);
        let claimedAny = false;
        for (const tr of claimable) {
            const revRes = await client.postRpc("ReviceTreasure", [tr.id]);
            if (revRes.ok) {
                claimedAny = true;
                console.log(`[CU-DIEM] Đã nhận thưởng cứ điểm ID=${tr.id}!`);
            } else {
                console.log(`[CU-DIEM] Lỗi nhận thưởng cứ điểm ID=${tr.id}: ${revRes.error || "lỗi"}`);
            }
            await sleep(350);
        }
        if (claimedAny) {
            tRes = await client.postRpc("PlayerTreasure", []);
            if (tRes.ok && tRes.data) {
                treasures = Array.isArray(tRes.data.treasures) ? tRes.data.treasures : [];
            }
        }
    }

    const busyHeroIds = Object.create(null);
    let occupiedCount = 0;

    for (const tr of treasures) {
        if (!tr) continue;
        occupiedCount++;
        if (tr.hero_ids) {
            for (const idStr of String(tr.hero_ids).split(",")) {
                const hid = Number(idStr.trim());
                if (hid > 0) busyHeroIds[hid] = true;
            }
        }
    }

    if (occupiedCount >= TREASURE_MAX_SLOTS) {
        console.log(`[CU-DIEM] Đã chiếm đủ ${occupiedCount}/${TREASURE_MAX_SLOTS} cứ điểm -> Không cần chiếm thêm.`);
        return;
    }

    const slotsToOccupy = TREASURE_MAX_SLOTS - occupiedCount;
    console.log(`[CU-DIEM] Hiện có ${occupiedCount}/${TREASURE_MAX_SLOTS} cứ điểm -> Tiến hành chiếm ${slotsToOccupy} lượt (Khai thác xương)...`);

    for (let turn = 1; turn <= slotsToOccupy; turn++) {
        const pickedIds = [];
        const pickedNames = [];

        for (const h of sortedHeros) {
            const hid = Number(h.hero_id || h.id);
            if (hid > 0 && !busyHeroIds[hid]) {
                pickedIds.push(hid);
                const hName = (heroMap[hid] && heroMap[hid].name) || `Hero_${hid}`;
                pickedNames.push(`${hName}(Lv.${Number(h.lv) || 0})`);
                if (pickedIds.length >= 5) break;
            }
        }

        if (pickedIds.length === 0) {
            console.log(`[CU-DIEM] Lượt ${turn}/${slotsToOccupy}: Không còn ninja khả dụng -> Dừng chiếm cứ điểm.`);
            break;
        }

        const lineupCsv = pickedIds.join(",");
        const dugRes = await client.postRpc("DugTreasure", [TREASURE_TYPE_BONE, lineupCsv]);
        if (!dugRes.ok) {
            console.log(`[CU-DIEM] Lượt ${turn}/${slotsToOccupy} thất bại: ${dugRes.error || "lỗi"}`);
            break;
        }

        for (const hid of pickedIds) {
            busyHeroIds[hid] = true;
        }
        console.log(`[CU-DIEM] Lượt ${turn}/${slotsToOccupy} thành công! Mục: Khai thác xương | Đội hình (${pickedIds.length}): ${pickedNames.join(", ")}`);

        if (turn < slotsToOccupy) {
            await sleep(500);
        }
    }
}

module.exports = {
    runAutoOccupyBoneTreasureIf1AM
};
