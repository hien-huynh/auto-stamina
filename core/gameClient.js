const AUTH_URL = "https://nro.legalistech.xyz:8443/__api/api/gate01/auth?api=signin";
const DEFAULT_RPC_URL = process.env.GAME_SERVER_URL || "https://nro.legalistech.xyz:8443/__api/s/2/rpc";
const BASE_GAME_URL = "https://nro.legalistech.xyz:8443";
const CONFIG_URL = `${BASE_GAME_URL}/res_vn/ConfigData.json`;
const FILES_JS_URL = `${BASE_GAME_URL}/src/Files.js`;

const CLIENT_V = "web:apk";
const DEFAULT_CLIENT_NRB = "fa5808464065";
const MIN_SP_TO_CONTINUE = 6;

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function randomDelayMs(minMs = 10000, maxMs = 12000) {
    return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

function isRateLimitMessage(msg) {
    const s = String(msg || "").toLowerCase();
    return s.includes("too fast") || s.includes("quá nhanh") || s.includes("rate") || s.includes("frequent") || s.includes("busy") || s.includes("thao tác");
}

function getVietnamTimeInfo() {
    const vnDate = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const hour = vnDate.getUTCHours();
    const minute = vnDate.getUTCMinutes();
    const hh = String(hour).padStart(2, "0");
    const mm = String(minute).padStart(2, "0");
    return { hour, minute, formatted: `${hh}:${mm} (UTC+7)` };
}

async function loadGameConfigs() {
    const [cfgRes, filesRes] = await Promise.all([
        fetch(CONFIG_URL),
        fetch(FILES_JS_URL).catch(() => null)
    ]);
    if (!cfgRes.ok) throw new Error(`Không tải được ConfigData.json: HTTP ${cfgRes.status}`);
    const rawText = await cfgRes.text();
    const raw = JSON.parse(rawText);

    let gameBundleUrl = `${BASE_GAME_URL}/bundle/game.ef152b9d.js`;
    let nrpatchBundleUrl = `${BASE_GAME_URL}/bundle/nrpatch.b5b5b3d8.js`;
    let clientNrb = DEFAULT_CLIENT_NRB;
    let nrpatchText = "";

    if (filesRes && filesRes.ok) {
        const filesTxt = await filesRes.text();
        const gMatch = filesTxt.match(/bundle\/game\.[^"']+\.js/);
        const pMatch = filesTxt.match(/bundle\/nrpatch\.[^"']+\.js/);
        if (gMatch) gameBundleUrl = `${BASE_GAME_URL}/${gMatch[0]}`;
        if (pMatch) nrpatchBundleUrl = `${BASE_GAME_URL}/${pMatch[0]}`;
    }

    try {
        const pRes = await fetch(nrpatchBundleUrl);
        if (pRes.ok) {
            nrpatchText = await pRes.text();
            const nrbMatch = nrpatchText.match(/NR_BATTLE_STAMP\s*=\s*["']([a-f0-9]+)["']/i);
            if (nrbMatch) clientNrb = nrbMatch[1];
        }
    } catch (_e) {}
    console.log(`[VERSION] NR_BATTLE_STAMP (nrb) = ${clientNrb}`);

    const heroMap = Object.create(null);
    for (const h of (raw.hero || [])) heroMap[Number(h.id)] = h;

    const heroQualityMap = Object.create(null);
    for (const q of (raw.hero_quality || [])) {
        heroQualityMap[`${Number(q.hero_id)}_${Number(q.quality)}`] = q;
    }

    const equipMap = Object.create(null);
    for (const e of (raw.equip || [])) equipMap[Number(e.id)] = e;

    const itemMap = Object.create(null);
    for (const it of (raw.item || [])) itemMap[Number(it.id)] = it;

    const chapterMap = Object.create(null);
    for (const ch of (raw.chapter || [])) chapterMap[Number(ch.id)] = ch;

    const taskMap = Object.create(null);
    for (const tk of (raw.task || [])) taskMap[Number(tk.id)] = tk;

    const globalVarMap = Object.create(null);
    for (const gv of (raw.global_var || [])) {
        if (gv && gv.k) globalVarMap[String(gv.k)] = gv.v_string;
    }

    const levelMap = Object.create(null);
    for (const lv of (raw.level || [])) {
        const l = Number(lv.level) || 0;
        if (l > 0) {
            levelMap[l] = {
                level: l,
                initSp: Number(lv.init_sp) || 0,
                upgExp: Number(lv.upg_exp) || 0
            };
        }
    }

    const heroLevelMap = Object.create(null);
    for (const hl of (raw.hero_level || [])) {
        const l = Number(hl.level) || 0;
        if (l > 0) {
            heroLevelMap[l] = Number(hl.upg_exp) || 0;
        }
    }

    const expBooks = (raw.item || [])
        .filter((it) => Number(it.item_type) === 1 && Number(it.add_exp) > 0)
        .map((it) => ({
            id: Number(it.id) || 0,
            name: String(it.name || `Book_${it.id}`),
            addExp: Number(it.add_exp) || 0
        }))
        .filter((b) => b.id > 0 && b.addExp > 0)
        .sort((a, b) => b.addExp - a.addExp);

    const spBuyTiers = (raw.goods2 || [])
        .filter((g) => Number(g.id) === 1001)
        .map((g) => ({
            buyCount: Number(g.buy_count) || 0,
            sp: Number(g.value) || 0,
            price: Number(g.price) || 0,
            needVipLv: Number(g.need_vip_lv) || 0
        }))
        .sort((a, b) => a.buyCount - b.buyCount);

    const goldBuyTiers = (raw.goods2 || [])
        .filter((g) => Number(g.id) === 2001)
        .map((g) => ({
            buyCount: Number(g.buy_count) || 0,
            gold: Number(g.value) || ((Number(g.price) || 10) * 1000),
            price: Number(g.price) || 0,
            needVipLv: Number(g.need_vip_lv) || 0
        }))
        .sort((a, b) => a.buyCount - b.buyCount);

    const dailyTaskList = (raw.daily_task || [])
        .filter((d) => d && d.task_type !== undefined && d.task_type !== null)
        .map((d) => ({ ...d, task_type: Number(d.task_type) }))
        .sort((a, b) => a.task_type - b.task_type);

    const schoolMap = Object.create(null);
    for (const sc of (raw.school || [])) {
        if (sc && sc.id) schoolMap[Number(sc.id)] = sc;
    }

    return {
        heroMap,
        heroQualityMap,
        equipMap,
        itemMap,
        chapterMap,
        taskMap,
        dailyTaskList,
        schoolMap,
        globalVarMap,
        levelMap,
        heroLevelMap,
        expBooks,
        spBuyTiers,
        goldBuyTiers,
        rawText,
        clientNrb,
        gameBundleUrl,
        nrpatchBundleUrl,
        nrpatchText
    };
}

function buildLineupCsv(sortedHeros) {
    const ids = [];
    for (const h of sortedHeros) {
        const hid = Number(h.hero_id || h.id);
        if (hid > 0) ids.push(hid);
        if (ids.length >= 5) break;
    }
    return ids.join(",");
}

function isHeroExpFull(hero, teamLv = 0, heroLevelMap = {}) {
    if (!hero) return false;
    const tLv = Number(teamLv) || 0;
    if (tLv <= 0) return false;
    const lv = Number(hero.lv || hero.level) || 0;
    if (lv < tLv) return false;
    const exp = Number(hero.exp) || 0;
    const maxExp = Number(heroLevelMap && heroLevelMap[lv]) || 0;
    if (maxExp > 0) return exp >= maxExp;
    return true;
}

// Xếp đội hình 5 tướng tối ưu nhận EXP (tham khảo cơ chế smart EXP swap của NRO_ALL_IN_ONE_TOOL):
// 1. Ưu tiên danh sách tướng nhận EXP do người dùng chọn (nếu chưa FULL EXP).
// 2. Các slot còn trống (hoặc tướng đã FULL EXP) sẽ tự động điền tướng chưa FULL có cấp gần Team Lv nhất.
// 3. Nếu toàn bộ tướng đã FULL EXP thì fallback về danh sách ưu tiên / top tướng mạnh nhất.
function buildSmartExpLineup(heros, { teamLv = 0, heroLevelMap = {}, heroMap = {}, preferredIds = [] } = {}) {
    const list = Array.isArray(heros) ? heros.filter(Boolean) : [];
    if (list.length === 0) {
        return { lineupCsv: "", picked: [], skippedFull: [], autoFilled: [] };
    }

    const byId = Object.create(null);
    for (const h of list) {
        const hid = Number(h.hero_id || h.id) || 0;
        if (hid > 0) byId[hid] = h;
    }

    const getName = (h) => {
        const hid = Number(h.hero_id || h.id) || 0;
        return (heroMap && heroMap[hid] && heroMap[hid].name) || `Hero_${hid}`;
    };

    const used = Object.create(null);
    const picked = [];
    const skippedFull = [];
    const autoFilled = [];

    const cleanPref = [];
    const seenPref = Object.create(null);
    for (const rawId of (Array.isArray(preferredIds) ? preferredIds : [])) {
        const hid = Number(rawId) || 0;
        if (hid > 0 && !seenPref[hid]) {
            seenPref[hid] = true;
            cleanPref.push(hid);
        }
    }

    // 1. Chọn trước các tướng trong hàng đợi nhận EXP nếu chưa FULL EXP
    for (const hid of cleanPref) {
        if (picked.length >= 5) break;
        const h = byId[hid];
        if (!h) continue;
        if (isHeroExpFull(h, teamLv, heroLevelMap)) {
            skippedFull.push(`${getName(h)}(Lv.${Number(h.lv || h.level) || 0} FULL)`);
            continue;
        }
        picked.push(h);
        used[hid] = true;
    }

    // 2. Điền các slot còn trống bằng tướng chưa FULL EXP có cấp gần nhất với Team Lv
    if (picked.length < 5) {
        const targetLv = Number(teamLv) || 999;
        const candidates = list
            .filter((h) => {
                const hid = Number(h.hero_id || h.id) || 0;
                if (!hid || used[hid]) return false;
                return !isHeroExpFull(h, teamLv, heroLevelMap);
            })
            .sort((a, b) => {
                const lvA = Number(a.lv || a.level) || 0;
                const lvB = Number(b.lv || b.level) || 0;
                const distA = Math.abs(targetLv - lvA);
                const distB = Math.abs(targetLv - lvB);
                if (distA !== distB) return distA - distB;
                if (lvB !== lvA) return lvB - lvA;
                const qDiff = (Number(b.quality) || 0) - (Number(a.quality) || 0);
                if (qDiff !== 0) return qDiff;
                return (Number(b.exp) || 0) - (Number(a.exp) || 0);
            });

        for (const cand of candidates) {
            if (picked.length >= 5) break;
            const hid = Number(cand.hero_id || cand.id) || 0;
            picked.push(cand);
            used[hid] = true;
            autoFilled.push(`${getName(cand)}(Lv.${Number(cand.lv || cand.level) || 0})`);
        }
    }

    // 3. Fallback nếu tất cả tướng đã FULL EXP -> bù lại từ hàng đợi ưu tiên rồi đến top tướng mạnh nhất
    if (picked.length < 5) {
        for (const hid of cleanPref) {
            if (picked.length >= 5) break;
            const h = byId[hid];
            if (h && !used[hid]) {
                picked.push(h);
                used[hid] = true;
            }
        }
    }
    if (picked.length < 5) {
        for (const h of list) {
            if (picked.length >= 5) break;
            const hid = Number(h.hero_id || h.id) || 0;
            if (hid && !used[hid]) {
                picked.push(h);
                used[hid] = true;
            }
        }
    }

    const lineupCsv = picked.map((h) => Number(h.hero_id || h.id)).filter(Boolean).join(",");
    return { lineupCsv, picked, skippedFull, autoFilled };
}

function createGameClient({ username, password, serverId = 0, nrb = DEFAULT_CLIENT_NRB } = {}) {
    const sid = Number(serverId) || 0;
    const rpcUrl = (sid >= 1 && sid <= 10)
        ? `https://nro.legalistech.xyz:8443/__api/s/${sid}/rpc`
        : DEFAULT_RPC_URL;
    const clientNrb = nrb || DEFAULT_CLIENT_NRB;

    let currentToken = null;
    let ridCounter = 1;
    const sessionPrefix = Date.now().toString(36);

    function nextRid() {
        return `${sessionPrefix}-${ridCounter++}`;
    }

    async function signIn() {
        const res = await fetch(AUTH_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify([username, password])
        });
        if (!res.ok) throw new Error(`SignIn HTTP lỗi: ${res.status}`);

        const data = await res.json();
        if (!Array.isArray(data) || data.length < 2) {
            throw new Error(`SignIn thất bại: ${JSON.stringify(data)}`);
        }
        return { userId: data[0], sessionKey: data[1] };
    }

    async function postRpc(funcName, params = [], maxRetries = 3) {
        const backoffSchedule = [800, 1500, 2500, 3500];
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            const headers = { "Content-Type": "application/json" };
            if (currentToken) headers["X-Token"] = currentToken;

            const body = JSON.stringify({
                func_name: funcName,
                params,
                rid: nextRid(),
                v: CLIENT_V,
                nrb: clientNrb
            });

            try {
                const res = await fetch(rpcUrl, { method: "POST", headers, body });
                const out = await res.json();

                if (out && out.token) {
                    currentToken = out.token;
                }

                const packets = Array.isArray(out.packets) ? out.packets : [];
                const mainPkg = packets.find((p) => (p.func_name || p.cmd) === funcName);
                const errPkg = packets.find((p) => p.error || p.err);

                if (errPkg) {
                    const errObj = errPkg.error || errPkg.err;
                    const errMsg = (typeof errObj === "object" && errObj && errObj.msg)
                        ? String(errObj.msg)
                        : JSON.stringify(errObj);

                    if (isRateLimitMessage(errMsg) && attempt < maxRetries) {
                        const waitMs = backoffSchedule[Math.min(attempt, backoffSchedule.length - 1)];
                        console.log(`[RATE-LIMIT] ${funcName}: ${errMsg} -> Nghỉ ${waitMs}ms...`);
                        await sleep(waitMs);
                        continue;
                    }
                    return { ok: false, error: errMsg, packets };
                }

                if (!res.ok || !mainPkg) {
                    return { ok: false, error: `HTTP ${res.status} / thiếu packet ${funcName}`, packets };
                }

                return { ok: true, data: mainPkg.data, packets };
            } catch (err) {
                console.error(`[NET_ERR] ${funcName} lần ${attempt + 1}:`, err.message);
                if (attempt === maxRetries) return { ok: false, error: err.message, packets: [] };
                await sleep(1000);
            }
        }
    }

    async function login() {
        console.log("1. Đang xác thực tài khoản (signin)...");
        const { userId, sessionKey } = await signIn();
        console.log(`   -> Thành công! UserID: ${userId}`);

        console.log("2. Đang đăng nhập vào Server (Login)...");
        let loginRes = await postRpc("Login", [userId, sessionKey, 0]);
        if (loginRes.ok && !currentToken && loginRes.data && Array.isArray(loginRes.data.roles) && loginRes.data.roles.length > 0) {
            const roles = loginRes.data.roles;
            // Server gộp: ưu tiên nhân vật có nr_origin khớp serverId; nếu nhiều hơn 1 hoặc không khớp thì lấy nhân vật cấp cao nhất
            const matchedOrigin = sid > 0
                ? roles.filter((r) => Number(r && r.nr_origin) === sid)
                : [];
            const pool = matchedOrigin.length > 0 ? matchedOrigin : roles;
            const picked = [...pool].sort((a, b) => (Number(b && b.team_lv) || 0) - (Number(a && a.team_lv) || 0))[0];
            const pickedPlayerId = Number(picked && picked.player_id) || 0;
            if (pickedPlayerId > 0) {
                console.log(`   -> Server gộp có ${roles.length} nhân vật -> Tự chọn [${picked.team_name || "NoName"}] (Lv.${picked.team_lv || 0}, S${picked.nr_origin || sid}, player_id=${pickedPlayerId})...`);
                loginRes = await postRpc("Login", [userId, sessionKey, pickedPlayerId]);
            }
        }
        if (!loginRes.ok || !currentToken) {
            throw new Error(`Đăng nhập Server thất bại: ${loginRes.error || "không có token"}`);
        }
        console.log("   -> Đăng nhập thành công! Đã có X-Token.");
        return { userId, sessionKey };
    }

    async function fetchPlayerState() {
        const pRes = await postRpc("PlayerInfo", []);
        if (!pRes.ok || !pRes.data || !pRes.data.player_attr) {
            throw new Error(`Lỗi PlayerInfo: ${pRes.error || "không có dữ liệu"}`);
        }
        const attr = pRes.data.player_attr;
        return {
            sp: Number(attr.sp) || 0,
            teamLv: Number(attr.team_lv) || 0,
            teamExp: Number(attr.team_exp) || 0,
            gold: Number(attr.gold) || 0,
            stone: Number(attr.stone) || 0,
            vipLv: Number(attr.vip_lv) || 0,
            rawAttr: attr
        };
    }

    async function checkStaminaAndDecide(contextLabel) {
        const player = await fetchPlayerState();
        const shouldContinue = player.sp >= MIN_SP_TO_CONTINUE;
        console.log(`[CHECK-SP] (${contextLabel}) Thể lực hiện tại: ${player.sp} SP | Team Lv.${player.teamLv}`);
        if (shouldContinue) {
            console.log(`[QUYẾT ĐỊNH] Còn ${player.sp} SP (>= ${MIN_SP_TO_CONTINUE} SP) -> TIẾP TỤC quét thuật tiếp theo.`);
        } else {
            console.log(`[QUYẾT ĐỊNH] Còn ${player.sp} SP (< ${MIN_SP_TO_CONTINUE} SP) -> DỪNG và kết thúc tác vụ.`);
        }
        return { shouldContinue, player };
    }

    async function fetchHerosAndBag() {
        const [herosRes, bagRes] = await Promise.all([
            postRpc("GetHeros", []),
            postRpc("BagInfo", [])
        ]);
        if (!herosRes.ok || !herosRes.data || !herosRes.data.heros) {
            throw new Error(`Lỗi GetHeros: ${herosRes.error || "không có dữ liệu"}`);
        }
        if (!bagRes.ok || !bagRes.data) {
            throw new Error(`Lỗi BagInfo: ${bagRes.error || "không có dữ liệu"}`);
        }

        const ownedItems = Object.create(null);
        for (const key in (bagRes.data.items || {})) {
            const it = bagRes.data.items[key];
            if (it && it.item_id) ownedItems[Number(it.item_id)] = Number(it.amount) || 0;
        }

        const ownedEquips = Object.create(null);
        for (const key in (bagRes.data.equip || {})) {
            const eq = bagRes.data.equip[key];
            if (eq && eq.equip_id) ownedEquips[Number(eq.equip_id)] = Number(eq.amount) || 0;
        }

        const heros = Object.values(herosRes.data.heros)
            .filter(Boolean)
            .sort((a, b) => {
                const lvDiff = (Number(b.lv) || 0) - (Number(a.lv) || 0);
                if (lvDiff !== 0) return lvDiff;
                const qDiff = (Number(b.quality) || 0) - (Number(a.quality) || 0);
                if (qDiff !== 0) return qDiff;
                return (Number(b.exp) || 0) - (Number(a.exp) || 0);
            });

        const lineupCsv = buildLineupCsv(heros);
        return {
            heros,
            lineupCsv,
            ownedItems,
            ownedEquips,
            herosObj: herosRes.data.heros,
            bagData: bagRes.data
        };
    }

    async function fetchSpBuyStatus(spBuyTiers = [], vipLv = 0) {
        const res = await postRpc("DailyGet", ["PLAYER_GOODS2_COUNT_ID_1001"]);
        const boughtToday = (res.ok && res.data && res.data.value !== undefined) ? (Number(res.data.value) || 0) : 0;
        const maxBuy = spBuyTiers.filter((t) => t.needVipLv <= Number(vipLv || 0)).length || 5;
        return { boughtToday, maxBuy };
    }

    async function buyStaminaTimes(requestedCount, spBuyTiers = [], playerState) {
        const count = Math.max(0, Number(requestedCount) || 0);
        if (count <= 0) return { bought: 0, totalSpAdded: 0, totalKcSpent: 0, spBuyStatus: null };

        let status = await fetchSpBuyStatus(spBuyTiers, playerState.vipLv);
        let bought = 0;
        let totalSpAdded = 0;
        let totalKcSpent = 0;

        for (let i = 1; i <= count; i++) {
            const nextTierNum = status.boughtToday + 1;
            const tier = spBuyTiers.find((t) => t.buyCount === nextTierNum);
            if (!tier || status.boughtToday >= status.maxBuy) {
                console.log(`[BUY-SP] Đã đạt giới hạn lượt mua SP trong ngày (${status.boughtToday}/${status.maxBuy}).`);
                break;
            }
            if (playerState.stone < tier.price) {
                console.log(`[BUY-SP] Không đủ Kim Cương mua lượt #${nextTierNum} (có ${playerState.stone} KC, cần ${tier.price} KC).`);
                break;
            }

            const bRes = await postRpc("BuyGoods2", [1001]);
            if (!bRes.ok) {
                console.log(`[BUY-SP] Lỗi BuyGoods2(1001) tại lượt #${nextTierNum}: ${bRes.error || "lỗi"}`);
                break;
            }

            bought++;
            totalSpAdded += tier.sp;
            totalKcSpent += tier.price;
            status.boughtToday++;
            playerState.sp += tier.sp;
            playerState.stone = Math.max(0, playerState.stone - tier.price);
            console.log(`[BUY-SP] Mua thành công lượt #${nextTierNum}/${status.maxBuy}: +${tier.sp} SP (-${tier.price} KC) | SP hiện tại ~${playerState.sp}`);
            await sleep(400);
        }

        const freshPlayer = await fetchPlayerState();
        const freshStatus = await fetchSpBuyStatus(spBuyTiers, freshPlayer.vipLv);
        return { bought, totalSpAdded, totalKcSpent, playerState: freshPlayer, spBuyStatus: freshStatus };
    }

    async function fetchGoldBuyStatus(goldBuyTiers = [], vipLv = 0) {
        const res = await postRpc("DailyGet", ["PLAYER_GOODS2_COUNT_ID_2001"]);
        const boughtToday = (res.ok && res.data && res.data.value !== undefined) ? (Number(res.data.value) || 0) : 0;
        let maxBuy = 5;
        if (Number(vipLv || 0) > 0 && Array.isArray(goldBuyTiers) && goldBuyTiers.length > 0) {
            let best = 0;
            for (const t of goldBuyTiers) {
                if (t.needVipLv <= Number(vipLv) && t.buyCount > best) best = t.buyCount;
            }
            if (best > 0) maxBuy = best;
        }
        return { boughtToday, maxBuy };
    }

    async function buyGoldTimes(requestedCount, goldBuyTiers = [], playerState) {
        const count = Math.max(0, Number(requestedCount) || 0);
        if (count <= 0) return { bought: 0, totalGoldAdded: 0, totalKcSpent: 0, goldBuyStatus: null };

        const goldBefore = Number(playerState.gold) || 0;
        let status = await fetchGoldBuyStatus(goldBuyTiers, playerState.vipLv);
        let bought = 0;
        let totalGoldEst = 0;
        let totalKcSpent = 0;

        for (let i = 1; i <= count; i++) {
            const nextTierNum = status.boughtToday + 1;
            const tier = goldBuyTiers.find((t) => t.buyCount === nextTierNum) || goldBuyTiers[goldBuyTiers.length - 1];
            if (!tier || status.boughtToday >= status.maxBuy) {
                console.log(`[BUY-GOLD] Đã đạt giới hạn lượt mua Vàng trong ngày (${status.boughtToday}/${status.maxBuy}).`);
                break;
            }
            if (playerState.stone < tier.price) {
                console.log(`[BUY-GOLD] Không đủ Kim Cương mua lượt #${nextTierNum} (có ${playerState.stone} KC, cần ${tier.price} KC).`);
                break;
            }

            const bRes = await postRpc("BuyGoods2", [2001]);
            if (!bRes.ok) {
                console.log(`[BUY-GOLD] Lỗi BuyGoods2(2001) tại lượt #${nextTierNum}: ${bRes.error || "lỗi"}`);
                break;
            }

            bought++;
            totalGoldEst += tier.gold;
            totalKcSpent += tier.price;
            status.boughtToday++;
            playerState.stone = Math.max(0, playerState.stone - tier.price);
            console.log(`[BUY-GOLD] Mua thành công lượt #${nextTierNum}/${status.maxBuy}: +~${tier.gold.toLocaleString("vi-VN")} Vàng (-${tier.price} KC)`);
            await sleep(400);
        }

        const freshPlayer = await fetchPlayerState();
        const freshStatus = await fetchGoldBuyStatus(goldBuyTiers, freshPlayer.vipLv);
        const realGoldDelta = Math.max(totalGoldEst, (Number(freshPlayer.gold) || 0) - goldBefore);
        return { bought, totalGoldAdded: realGoldDelta, totalKcSpent, playerState: freshPlayer, goldBuyStatus: freshStatus };
    }

    return {
        rpcUrl,
        postRpc,
        login,
        fetchPlayerState,
        checkStaminaAndDecide,
        fetchHerosAndBag,
        fetchSpBuyStatus,
        buyStaminaTimes,
        fetchGoldBuyStatus,
        buyGoldTimes
    };
}

module.exports = {
    MIN_SP_TO_CONTINUE,
    sleep,
    randomDelayMs,
    getVietnamTimeInfo,
    loadGameConfigs,
    isHeroExpFull,
    buildSmartExpLineup,
    createGameClient
};
