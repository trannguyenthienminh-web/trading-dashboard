// ============================================================================
// chart-engine.js — Indicator Math, Canvas Overlay Renderer & AI Scan Helpers
// Used by dashboard.html (Lightweight Charts v4.1.1)
// ============================================================================
(function (global) {
  'use strict';

  function decimalsFor(symbol, price) {
    const s = String(symbol || '').toUpperCase();
    if (s.includes('JPY')) return 3;
    if (s.includes('EUR') || s.includes('GBP')) return 5;
    if (s.includes('BTC')) return 1;
    if (price && price < 10) return 5;
    return 2;
  }

  function fmtPrice(val, symbol) {
    if (val === null || val === undefined || isNaN(val)) return '—';
    const d = decimalsFor(symbol, val);
    return Number(val).toFixed(d);
  }

  // ── ATR (14) ──────────────────────────────────────────────────────────────
  function calcATR(candles, period = 14) {
    if (!candles || candles.length < 2) return 0;
    const trs = [];
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i], p = candles[i - 1];
      const tr = Math.max(
        c.high - c.low,
        Math.abs(c.high - p.close),
        Math.abs(c.low - p.close)
      );
      trs.push(tr);
    }
    const slice = trs.slice(-period);
    return slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
  }

  // ── Rolling VWAP (Ngắn / Trung / Dài hạn) ─────────────────────────────────
  function calcRollingVWAP(candles, period = 20) {
    const out = [];
    const upper = [];
    const lower = [];
    for (let i = 0; i < candles.length; i++) {
      if (i < period - 1) {
        out.push(null); upper.push(null); lower.push(null);
        continue;
      }
      let pvSum = 0, vSum = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const c = candles[j];
        const tp = (c.high + c.low + c.close) / 3;
        const vol = Math.max(1, Number(c.volume) || Math.round(Math.abs(c.high - c.low) * 1000) + 1);
        pvSum += tp * vol;
        vSum += vol;
      }
      const vwap = pvSum / vSum;
      let varSum = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const c = candles[j];
        const tp = (c.high + c.low + c.close) / 3;
        varSum += Math.pow(tp - vwap, 2);
      }
      const std = Math.sqrt(varSum / period);
      out.push(vwap);
      upper.push(vwap + std);
      lower.push(vwap - std);
    }
    return { vwap: out, upper, lower };
  }

  // ── Volume Profile: VAH, POC (Mức giá cân bằng), VAL, Supply/Demand, Heatmap ──
  function calcVolumeProfile(candles, numBins = 36) {
    if (!candles || candles.length < 10) return null;
    const recent = candles.slice(-180);
    let minP = Infinity, maxP = -Infinity;
    for (const c of recent) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    const range = maxP - minP;
    if (range <= 0) return null;

    const binSize = range / numBins;
    const bins = Array.from({ length: numBins }, (_, i) => ({
      priceLow: minP + i * binSize,
      priceHigh: minP + (i + 1) * binSize,
      priceMid: minP + (i + 0.5) * binSize,
      vol: 0,
    }));

    let totalVol = 0;
    for (const c of recent) {
      const vol = Math.max(1, Number(c.volume) || Math.round((c.high - c.low) * 1000) + 1);
      const lowIdx = Math.max(0, Math.min(numBins - 1, Math.floor((c.low - minP) / binSize)));
      const highIdx = Math.max(0, Math.min(numBins - 1, Math.floor((c.high - minP) / binSize)));
      const span = Math.max(1, highIdx - lowIdx + 1);
      const perBin = vol / span;
      for (let b = lowIdx; b <= highIdx; b++) {
        bins[b].vol += perBin;
        totalVol += perBin;
      }
    }

    let pocIdx = 0;
    for (let i = 1; i < bins.length; i++) {
      if (bins[i].vol > bins[pocIdx].vol) pocIdx = i;
    }
    const maxBinVol = Math.max(1, bins[pocIdx].vol);

    // Value Area (70% volume around POC)
    let vaVol = bins[pocIdx].vol;
    let hi = pocIdx, lo = pocIdx;
    const target = totalVol * 0.7;
    while (vaVol < target && (hi < numBins - 1 || lo > 0)) {
      const nextHi = hi < numBins - 1 ? bins[hi + 1].vol : -1;
      const nextLo = lo > 0 ? bins[lo - 1].vol : -1;
      if (nextHi >= nextLo) { hi++; vaVol += bins[hi].vol; }
      else { lo--; vaVol += bins[lo].vol; }
    }

    const vah = bins[hi].priceHigh;
    const poc = bins[pocIdx].priceMid;
    const val = bins[lo].priceLow;
    const step = Math.max((vah - val) * 0.22, range * 0.06);

    // Top liquidity pools (local maxima)
    const pools = [];
    for (let i = 1; i < bins.length - 1; i++) {
      if (bins[i].vol >= bins[i - 1].vol && bins[i].vol >= bins[i + 1].vol && bins[i].vol >= maxBinVol * 0.45) {
        pools.push({
          priceLow: bins[i].priceLow,
          priceHigh: bins[i].priceHigh,
          priceMid: bins[i].priceMid,
          vol: Math.round(bins[i].vol),
          ratio: bins[i].vol / maxBinVol,
        });
      }
    }

    return {
      minP, maxP, range, bins, maxBinVol,
      vah, poc, val,
      supply: { low: vah + step * 0.4, high: vah + step * 1.15 },
      supplyFuture: { low: Math.min(maxP, vah + step * 1.6), high: maxP + step * 0.35 },
      demand: { low: val - step * 1.15, high: val - step * 0.4 },
      demandFuture: { low: minP - step * 0.35, high: Math.max(minP, val - step * 1.6) },
      pools,
    };
  }

  // ── Box Cam (Key Session Range) & Box Tím (Recent Imbalance/FVG) ──────────
  function calcBoxes(candles) {
    if (!candles || candles.length < 25) return { orange: null, purple: null };
    const sliceCam = candles.slice(-45, -10);
    let camH = -Infinity, camL = Infinity;
    for (const c of sliceCam) {
      if (c.high > camH) camH = c.high;
      if (c.low < camL) camL = c.low;
    }
    const midCam = (camH + camL) / 2;
    const padCam = (camH - camL) * 0.16;

    // Box Tím: tìm FVG gần nhất hoặc vùng thân nến mạnh gần nhất
    let purple = null;
    for (let i = candles.length - 2; i >= Math.max(2, candles.length - 60); i--) {
      const cPrev = candles[i - 2], cNext = candles[i];
      if (cNext.low > cPrev.high) {
        purple = { startTime: candles[i - 1].time, low: cPrev.high, high: cNext.low, label: 'FVG BUY' };
        break;
      }
      if (cNext.high < cPrev.low) {
        purple = { startTime: candles[i - 1].time, low: cNext.high, high: cPrev.low, label: 'FVG SELL' };
        break;
      }
    }
    if (!purple) {
      const last = candles[candles.length - 1];
      const atr = calcATR(candles, 14) || (last.high - last.low) || 1;
      purple = {
        startTime: candles[Math.max(0, candles.length - 28)].time,
        low: last.close - atr * 0.25,
        high: last.close + atr * 0.25,
        label: 'KEY ZONE',
      };
    }

    return {
      orange: {
        startTime: sliceCam[0].time,
        low: midCam - padCam,
        high: midCam + padCam,
        label: 'BOX CAM',
      },
      purple,
    };
  }

  // ── ZigZag Pivots & QM / BOS Markers ──────────────────────────────────────
  function calcPivotsAndQM(candles, lookback = 5) {
    if (!candles || candles.length < lookback * 2 + 2) return { pivots: [], markers: [] };
    const pivots = [];
    for (let i = lookback; i < candles.length - lookback; i++) {
      let isHigh = true, isLow = true;
      for (let j = i - lookback; j <= i + lookback; j++) {
        if (j === i) continue;
        if (candles[j].high >= candles[i].high) isHigh = false;
        if (candles[j].low <= candles[i].low) isLow = false;
      }
      if (isHigh) {
        if (!pivots.length || pivots[pivots.length - 1].type === 'L') {
          pivots.push({ idx: i, time: candles[i].time, price: candles[i].high, type: 'H' });
        } else if (candles[i].high > pivots[pivots.length - 1].price) {
          pivots[pivots.length - 1] = { idx: i, time: candles[i].time, price: candles[i].high, type: 'H' };
        }
      } else if (isLow) {
        if (!pivots.length || pivots[pivots.length - 1].type === 'H') {
          pivots.push({ idx: i, time: candles[i].time, price: candles[i].low, type: 'L' });
        } else if (candles[i].low < pivots[pivots.length - 1].price) {
          pivots[pivots.length - 1] = { idx: i, time: candles[i].time, price: candles[i].low, type: 'L' };
        }
      }
    }

    const markers = [];
    for (let k = 2; k < pivots.length; k++) {
      const p0 = pivots[k - 2], p1 = pivots[k - 1], p2 = pivots[k];
      if (p2.type === 'H' && p0.type === 'H' && p2.price > p0.price) {
        markers.push({
          time: p2.time,
          position: 'aboveBar',
          color: '#e74c3c',
          shape: 'arrowDown',
          text: 'QM',
        });
      } else if (p2.type === 'L' && p0.type === 'L' && p2.price < p0.price) {
        markers.push({
          time: p2.time,
          position: 'belowBar',
          color: '#2ecc71',
          shape: 'arrowUp',
          text: 'QB',
        });
      } else if (k >= pivots.length - 4) {
        markers.push({
          time: p2.time,
          position: p2.type === 'H' ? 'aboveBar' : 'belowBar',
          color: p2.type === 'H' ? '#f59e0b' : '#38bdf8',
          shape: 'circle',
          text: p2.type === 'H' ? 'BO-SELL' : 'BO-BUY',
        });
      }
    }

    return { pivots, markers };
  }

  // ── Setup Rules Matrix (Bảng Setup nổi trên Chart) ────────────────────────
  function evaluateSetupMatrix(candles, vp, vwapS, vwapM, vwapL, prices, symbol) {
    if (!candles || candles.length < 30) return null;
    const last = candles[candles.length - 1];
    const prev = candles[candles.length - 2];
    const price = last.close;
    const atr = calcATR(candles, 14);

    const lastVal = (arr) => {
      for (let i = arr.length - 1; i >= 0; i--) if (arr[i] !== null) return arr[i];
      return price;
    };
    const vS = lastVal(vwapS.vwap);
    const vM = lastVal(vwapM.vwap);
    const vL = lastVal(vwapL.vwap);

    const isBullCandle = last.close >= last.open;
    const bullBias = (price > vS ? 1 : 0) + (price > vM ? 1 : 0) + (price > vL ? 1 : 0);
    const bearBias = 3 - bullBias;

    const r1Pass = (isBullCandle && bullBias >= 2) || (!isBullCandle && bearBias >= 2);
    const r2Dir = price > (vp ? vp.poc : prev.close) ? 'BO-BUY' : 'BO-SELL';
    const r2Pass = (r2Dir === 'BO-BUY' && bullBias >= 2) || (r2Dir === 'BO-SELL' && bearBias >= 2);
    const r3Pass = vp ? (price >= vp.val && price <= vp.vah) : false;
    const r4Status = Math.abs(price - vS) < atr * 0.25 ? 'SIDEWAY' : (price > vS ? 'TĂNG (BUY)' : 'GIẢM (SELL)');
    const r5Status = Math.abs(price - vM) < atr * 0.35 ? 'SIDEWAY' : (price > vM ? 'TĂNG (BUY)' : 'GIẢM (SELL)');
    const r6Status = Math.abs(price - vL) < atr * 0.45 ? 'SIDEWAY' : (price > vL ? 'TĂNG (BUY)' : 'GIẢM (SELL)');

    const rules = [
      { label: 'RULE 1: NẾN ĐỒNG THUẬN', value: isBullCandle ? 'XANH (MUA)' : 'ĐỎ (BÁN)', ok: r1Pass },
      { label: 'RULE 2: CẤU TRÚC MARKET', value: `${r2Dir} · ${fmtPrice(vp ? vp.poc : price, symbol)}`, ok: r2Pass },
      { label: 'RULE 3: VÙNG VALUE AREA', value: vp ? (price > vp.vah ? 'TRÊN VAH' : price < vp.val ? 'DƯỚI VAL' : 'TRONG VAH-VAL') : 'CHƯA XÁC ĐỊNH', ok: r3Pass },
      { label: 'RULE 4: VWAP NGẮN HẠN', value: r4Status, ok: r4Status !== 'SIDEWAY' },
      { label: 'RULE 5: VWAP TRUNG HẠN', value: r5Status, ok: r5Status !== 'SIDEWAY' },
      { label: 'RULE 6: VWAP DÀI HẠN', value: r6Status, ok: r6Status !== 'SIDEWAY' },
    ];
    const score = rules.filter(r => r.ok).length;
    const conclusion = score >= 5 ? `${score}/6 — ĐẠT ĐIỀU KIỆN MẠNH` : score >= 4 ? `${score}/6 — CÂN NHẮC VÀO LỆNH` : `${score}/6 — KHÔNG ĐẠT ĐIỀU KIỆN`;

    // Risk / Lot gợi ý cho vốn $10,000 rủi ro 1% ($100) với SL ~ 1.5*ATR
    const slDist = Math.max(atr * 1.5, price * 0.001);
    const lotEst = Math.max(0.01, Math.min(2.0, +(100 / (slDist * 100)).toFixed(2)));

    return {
      symbol,
      price,
      rules,
      score,
      conclusion,
      passed: score >= 4,
      lotText: `Gợi ý ~${lotEst} lot (SL ~${fmtPrice(slDist, symbol)} | Risk 1%)`,
      zoneNote: vp
        ? `VAH: ${fmtPrice(vp.vah, symbol)} · MGCB: ${fmtPrice(vp.poc, symbol)} · VAL: ${fmtPrice(vp.val, symbol)}`
        : 'Đang tính vùng giá...',
      refs: [
        { name: 'XAU/USD', price: prices?.xauusd ? Number(prices.xauusd).toFixed(2) : '—', trend: bullBias >= 2 ? 'BUY' : 'SELL' },
        { name: 'BTC/USD', price: prices?.btcusd ? Number(prices.btcusd).toFixed(0) : '—', trend: prices?.btcusd ? 'LIVE' : '—' },
        { name: 'EUR/USD', price: prices?.eurusd ? Number(prices.eurusd).toFixed(5) : '—', trend: prices?.eurusd ? 'LIVE' : '—' },
        { name: 'US OIL',  price: prices?.usoil  ? Number(prices.usoil).toFixed(2)  : '—', trend: prices?.usoil  ? 'LIVE' : '—' },
      ],
    };
  }

  // ── Deterministic Local Fallback khi chưa kết nối được /api/ai-scan ───────
  function buildLocalScanFallback(mode, symbol, timeframe, candles, vp, pivots) {
    const last = candles[candles.length - 1];
    const price = last.close;
    const atr = Math.max(calcATR(candles, 14), price * 0.001);
    const d = decimalsFor(symbol, price);
    const round = (n) => Number(n.toFixed(d));

    const hasVp = !!(vp && Number.isFinite(vp.poc));
    const poc = hasVp ? vp.poc : price;
    const vah = hasVp ? vp.vah : price + atr * 2;
    const val = hasVp ? vp.val : price - atr * 2;
    let isBull;
    if (hasVp) {
      isBull = price >= poc;
    } else {
      // Không có Volume Profile: xác định xu hướng theo chuỗi nến gần nhất thay vì mặc định BUY
      const recent = candles.slice(-5);
      const refOpen = recent.length ? recent[0].open : last.open;
      isBull = price !== refOpen ? (price > refOpen) : (last.close >= last.open);
    }

    if (mode === 'pattern') {
      const recentPivots = (pivots || []).slice(-6);
      let hi = -Infinity, lo = Infinity;
      const sample = recentPivots.length >= 4 ? recentPivots : candles.slice(-30);
      for (const p of sample) {
        const valH = p.price !== undefined ? p.price : p.high;
        const valL = p.price !== undefined ? p.price : p.low;
        if (valH > hi) hi = valH;
        if (valL < lo) lo = valL;
      }
      const upper = round(hi);
      const lower = round(lo);
      const entry = round(isBull ? lower + (upper - lower) * 0.15 : upper - (upper - lower) * 0.15);
      const sl = round(isBull ? lower - atr * 0.8 : upper + atr * 0.8);
      const tp1 = round((upper + lower) / 2);
      const tp2 = round(isBull ? upper : lower);
      const patternName = Math.abs(upper - lower) < atr * 4.5 ? 'Ranging Channel' : (isBull ? 'Ascending Channel' : 'Descending Channel');

      return {
        mode: 'pattern',
        symbol,
        timeframe,
        direction: isBull ? 'BUY' : 'SELL',
        order_type: isBull ? 'CANH BUY BIÊN DƯỚI' : 'CANH SELL BIÊN TRÊN',
        entry, sl, tp1, tp2,
        rr: 1.8,
        pattern_name: patternName,
        upper_bound: upper,
        lower_bound: lower,
        valid_until: '35 nến tới',
        voice_summary: `Phân tích mô hình giá ${symbol}. Phát hiện ${patternName}, biên trên ${upper}, biên dưới ${lower}. Đang chờ giá tiếp cận biên để kích hoạt tín hiệu.`,
        analysis_text:
          `📐 **PHÂN TÍCH MÔ HÌNH GIÁ · ${symbol} (${timeframe})**\n` +
          `• Giá đóng nến gần nhất: **${round(price)}**\n` +
          `• Mô hình nổi bật: **${patternName}** (quét ${recentPivots.length} điểm ZigZag)\n` +
          `• Biên trên (Kháng cự): **${upper}** — vùng canh SELL\n` +
          `• Biên dưới (Hỗ trợ): **${lower}** — vùng canh BUY\n` +
          `• Ngưỡng phá vỡ hủy mô hình: đóng nến > **${round(upper + atr * 0.4)}** hoặc < **${round(lower - atr * 0.4)}**\n` +
          `• Kịch bản: Chờ giá tiếp cận biên để vào lệnh với SL **${sl}**, TP **${tp2}**.\n` +
          `_Tài liệu tham khảo, không phải khuyến nghị đầu tư._`,
      };
    }

    const multSL = mode === 'scalping' ? 0.9 : mode === 'hybrid' ? 1.4 : 1.8;
    const multRR = mode === 'scalping' ? 1.5 : mode === 'hybrid' ? 2.0 : 1.8;
    const entryOffset = mode === 'scalping' ? 0 : (isBull ? atr * 0.35 : -atr * 0.35);

    const entry = round(price + entryOffset);
    const sl = round(isBull ? entry - atr * multSL : entry + atr * multSL);
    const riskDist = Math.abs(entry - sl);
    const tp1 = round(isBull ? entry + riskDist * (multRR * 0.65) : entry - riskDist * (multRR * 0.65));
    const tp2 = round(isBull ? entry + riskDist * multRR : entry - riskDist * multRR);
    const orderType = mode === 'scalping'
      ? (isBull ? 'BUY MARKET' : 'SELL MARKET')
      : (isBull ? 'LỆNH CHỜ BUY STOP' : 'LỆNH CHỜ SELL STOP');

    const titleMap = { swing: 'PHÂN TÍCH SWING', scalping: 'SCALPING SIGNAL', hybrid: 'PHÂN TÍCH HYBRID' };
    return {
      mode,
      symbol,
      timeframe,
      direction: isBull ? 'BUY' : 'SELL',
      order_type: orderType,
      entry, sl, tp1, tp2,
      rr: multRR,
      pattern_name: '',
      upper_bound: null,
      lower_bound: null,
      valid_until: mode === 'scalping' ? '3 nến tới' : 'Đóng nến kế tiếp',
      voice_summary: `Phân tích ${mode.toUpperCase()} trên ${symbol}. Kịch bản ưu tiên là ${isBull ? 'MUA' : 'BÁN'} tại vùng ${entry}, dừng lỗ ${sl}, chốt lời ${tp2}. Tỷ lệ R R khoảng 1 chia ${multRR}.`,
      analysis_text:
        `**${titleMap[mode] || 'PHÂN TÍCH AI'} ${timeframe} · ${symbol}**\n` +
        `1. Trạng thái: **${isBull ? 'TĂNG (trên MGCB)' : 'GIẢM (dưới MGCB)'}** · Giá hiện tại ${round(price)}\n` +
        `2. Vùng giá: VAH **${round(vah)}** · MGCB **${round(poc)}** · VAL **${round(val)}**\n` +
        `3. Kế hoạch: **${orderType}** tại **${entry}**\n` +
        `   • SL: **${sl}** (rủi ro ${round(riskDist)})\n` +
        `   • TP1: **${tp1}** · TP2: **${tp2}** (R:R **1:${multRR}**)\n` +
        `4. Hủy lệnh nếu giá đóng nến vượt qua **${sl}** trước khi khớp.\n` +
        `_Tài liệu tham khảo, không phải khuyến nghị đầu tư._`,
    };
  }

  // ── Canvas Overlay Renderer (Vẽ Zone, Box, Heatmap, Liquidity, AI Box, Pattern, Radar Anim) ──
  const MODE_THEMES = {
    swing:    { hex: '#38bdf8', rgb: '56, 189, 248',  label: 'SWING' },
    scalping: { hex: '#f59e0b', rgb: '245, 158, 11',  label: 'SCALPING' },
    hybrid:   { hex: '#c084fc', rgb: '192, 132, 252', label: 'HYBRID' },
    pattern:  { hex: '#10b981', rgb: '16, 185, 129',  label: 'MÔ HÌNH GIÁ' },
  };

  function drawChartOverlay(ctx, width, height, state) {
    ctx.clearRect(0, 0, width, height);
    const {
      priceChart, candleSeries, candles, symbol, isLight,
      activeLayers, vp, boxes, pivots, aiScan, aiScanVisible, scanAnim,
    } = state;

    if (!priceChart || !candleSeries || !candles || !candles.length) return;

    const p2y = (p) => {
      try { return candleSeries.priceToCoordinate(Number(p)); } catch { return null; }
    };
    const t2x = (t) => {
      try { return priceChart.timeScale().timeToCoordinate(t); } catch { return null; }
    };

    const lastCandle = candles[candles.length - 1];
    const lastX = t2x(lastCandle.time);
    const plotRight = width - 68; // chừa chỗ cho price scale bên phải

    // 1) HEATMAP (PHẢI)
    if (activeLayers.heatmap && vp && vp.bins) {
      const hmWidth = Math.min(180, plotRight * 0.28);
      const startX = plotRight - hmWidth;
      for (const b of vp.bins) {
        const yTop = p2y(b.priceHigh);
        const yBot = p2y(b.priceLow);
        if (yTop === null || yBot === null) continue;
        const h = Math.max(2, Math.abs(yBot - yTop));
        const ratio = b.vol / vp.maxBinVol;
        if (ratio < 0.15) continue;
        const alpha = 0.08 + ratio * 0.42;
        const grad = ctx.createLinearGradient(startX, 0, plotRight, 0);
        grad.addColorStop(0, `rgba(245, 180, 40, 0)`);
        grad.addColorStop(0.6, `rgba(245, 160, 30, ${(alpha * 0.7).toFixed(2)})`);
        grad.addColorStop(1, `rgba(255, 210, 60, ${alpha.toFixed(2)})`);
        ctx.fillStyle = grad;
        ctx.fillRect(startX, Math.min(yTop, yBot), hmWidth, h);
      }
    }

    // 2) BÓNG THANH KHOẢN (Liquidity Pools bên phải)
    if (activeLayers.liquidity && vp && vp.pools) {
      const liqW = Math.min(140, plotRight * 0.22);
      const startX = plotRight - liqW;
      const curPrice = lastCandle.close;
      for (const pool of vp.pools) {
        const yTop = p2y(pool.priceHigh);
        const yBot = p2y(pool.priceLow);
        if (yTop === null || yBot === null) continue;
        const isAbove = pool.priceMid >= curPrice;
        const y = Math.min(yTop, yBot);
        const h = Math.max(14, Math.abs(yBot - yTop));
        ctx.fillStyle = isAbove ? 'rgba(46, 204, 113, 0.16)' : 'rgba(231, 76, 60, 0.18)';
        ctx.fillRect(startX, y, liqW, h);
        ctx.strokeStyle = isAbove ? 'rgba(46, 204, 113, 0.55)' : 'rgba(231, 76, 60, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(startX, y, liqW, h);

        ctx.fillStyle = isLight ? '#111827' : '#f1f5f9';
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`LIQ ${pool.vol} · ${fmtPrice(pool.priceMid, symbol)}`, startX + liqW / 2, y + h / 2 + 3);
      }
    }

    // 3) HỘP FIBO & ZONE (Supply, VAH, Mức Giá Cân Bằng, VAL, Demand)
    if (activeLayers.fiboZone && vp) {
      const zoneX = Math.max(60, Math.min(plotRight - 220, (lastX || plotRight * 0.65) + 12));
      const zoneW = 128;

      const drawZoneBox = (low, high, fill, stroke, label) => {
        const y1 = p2y(high), y2 = p2y(low);
        if (y1 === null || y2 === null) return;
        const y = Math.min(y1, y2), h = Math.max(16, Math.abs(y2 - y1));
        ctx.fillStyle = fill;
        ctx.fillRect(zoneX, y, zoneW, h);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1;
        ctx.strokeRect(zoneX, y, zoneW, h);
        ctx.fillStyle = stroke;
        ctx.font = '700 10px "Space Grotesk", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(label, zoneX + zoneW + 8, y + h / 2 + 3);
      };

      drawZoneBox(vp.supply.low, vp.supply.high, 'rgba(231, 76, 60, 0.14)', '#e74c3c', 'SUPPLY');
      drawZoneBox(vp.demand.low, vp.demand.high, 'rgba(46, 204, 113, 0.14)', '#2ecc71', 'DEMAND');

      const drawBadgeLine = (priceVal, title, borderColor, bgColor, textColor) => {
        const y = p2y(priceVal);
        if (y === null || y < 10 || y > height - 10) return;
        // Horizontal line across chart
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotRight, y);
        ctx.stroke();
        ctx.restore();

        // Center badge
        const bw = 122, bh = 28;
        const bx = zoneX + 3, by = y - bh / 2;
        ctx.fillStyle = bgColor;
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = 1.2;
        ctx.strokeRect(bx, by, bw, bh);

        ctx.fillStyle = textColor;
        ctx.font = '700 9px "Space Grotesk", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(title, bx + bw / 2, by + 11);
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.fillText(fmtPrice(priceVal, symbol), bx + bw / 2, by + 23);
      };

      const badgeBg = isLight ? 'rgba(255,255,255,0.94)' : 'rgba(12,15,22,0.92)';
      const badgeText = isLight ? '#111827' : '#ffffff';
      drawBadgeLine(vp.vah, 'VAH', '#2ecc71', badgeBg, badgeText);
      drawBadgeLine(vp.poc, 'MỨC GIÁ CÂN BẰNG', '#f5c842', badgeBg, badgeText);
      drawBadgeLine(vp.val, 'VAL', '#e74c3c', badgeBg, badgeText);
    }

    // 4) BOX CAM & BOX TÍM
    if (activeLayers.boxCam && boxes && boxes.orange) {
      const b = boxes.orange;
      const x1 = Math.max(0, t2x(b.startTime) ?? 40);
      const y1 = p2y(b.high), y2 = p2y(b.low);
      if (y1 !== null && y2 !== null) {
        ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
        ctx.fillRect(x1, Math.min(y1, y2), plotRight - x1, Math.max(6, Math.abs(y2 - y1)));
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.7)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x1, Math.min(y1, y2), plotRight - x1, Math.max(6, Math.abs(y2 - y1)));
      }
    }
    if (activeLayers.boxTim && boxes && boxes.purple) {
      const b = boxes.purple;
      const x1 = Math.max(0, t2x(b.startTime) ?? 40);
      const y1 = p2y(b.high), y2 = p2y(b.low);
      if (y1 !== null && y2 !== null) {
        ctx.fillStyle = 'rgba(168, 85, 247, 0.22)';
        ctx.fillRect(x1, Math.min(y1, y2), plotRight - x1, Math.max(6, Math.abs(y2 - y1)));
        ctx.strokeStyle = 'rgba(192, 132, 252, 0.85)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(x1, Math.min(y1, y2), plotRight - x1, Math.max(6, Math.abs(y2 - y1)));
      }
    }

    // 5) AI SCAN OVERLAY: MÔ HÌNH GIÁ (ZigZag Channel) HOẶC SWING/SCALPING/HYBRID RISK-REWARD BOX
    if (aiScan && aiScanVisible) {
      if (aiScan.mode === 'pattern') {
        const pts = (pivots || []).slice(-6);
        if (pts.length >= 2) {
          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          pts.forEach((pt, idx) => {
            const x = t2x(pt.time), y = p2y(pt.price);
            if (x === null || y === null) return;
            if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          });
          ctx.stroke();

          // Numbered pivot labels 0..5
          pts.forEach((pt, idx) => {
            const x = t2x(pt.time), y = p2y(pt.price);
            if (x === null || y === null) return;
            ctx.fillStyle = '#38bdf8';
            ctx.beginPath();
            ctx.arc(x, y, 3.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.font = '700 10px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillText(String(idx), x, pt.type === 'H' ? y - 7 : y + 13);
          });

          // Upper / lower channel box
          const xStart = t2x(pts[0].time) ?? (plotRight - 200);
          const xEnd = Math.min(plotRight - 10, (lastX || plotRight - 60) + 40);
          const yUp = p2y(aiScan.upper_bound);
          const yLo = p2y(aiScan.lower_bound);
          if (yUp !== null && yLo !== null) {
            ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
            ctx.fillRect(xStart, Math.min(yUp, yLo), Math.max(40, xEnd - xStart), Math.abs(yLo - yUp));
            ctx.strokeStyle = '#38bdf8';
            ctx.setLineDash([5, 3]);
            ctx.strokeRect(xStart, Math.min(yUp, yLo), Math.max(40, xEnd - xStart), Math.abs(yLo - yUp));
            ctx.setLineDash([]);

            // Pattern name pill
            const pillText = aiScan.pattern_name || 'Ranging Channel';
            ctx.font = '700 11px "Space Grotesk", sans-serif';
            const tw = ctx.measureText(pillText).width + 16;
            const px = xStart + (xEnd - xStart) / 2 - tw / 2;
            const py = Math.max(yUp, yLo) + 8;
            ctx.fillStyle = '#1e293b';
            ctx.fillRect(px, py, tw, 20);
            ctx.strokeStyle = '#38bdf8';
            ctx.strokeRect(px, py, tw, 20);
            ctx.fillStyle = '#e0f2fe';
            ctx.textAlign = 'center';
            ctx.fillText(pillText, px + tw / 2, py + 14);
          }
          ctx.restore();
        }
      }

      // Risk-Reward Position Box (cho Swing, Scalping, Hybrid, và cả Pattern nếu có Entry/SL/TP)
      const yEntry = p2y(aiScan.entry);
      const ySL = p2y(aiScan.sl);
      const yTP = p2y(aiScan.tp2 || aiScan.tp1);
      const yTP1 = aiScan.tp1 ? p2y(aiScan.tp1) : null;
      if (yEntry !== null && ySL !== null && yTP !== null) {
        const animPhase = scanAnim ? scanAnim.phase : 'idle';
        const animProg  = scanAnim && animPhase === 'revealing' ? Math.max(0, Math.min(1, scanAnim.progress ?? 1)) : 1;
        const easeOut   = 1 - Math.pow(1 - animProg, 3);
        const boxAlpha  = animPhase === 'revealing' ? Math.min(1, animProg * 1.8) : 1;
        const theme     = MODE_THEMES[aiScan.mode] || MODE_THEMES.swing;

        const boxW = aiScan.mode === 'scalping' ? 125 : 165;
        const boxX = Math.max(40, Math.min(plotRight - boxW - 16, (lastX || plotRight * 0.65) + 4));

        // Pivot lock-on flash trong pha đầu reveal (0..0.55)
        if (animPhase === 'revealing' && animProg < 0.55 && pivots && pivots.length) {
          const fl = (1 - animProg / 0.55);
          ctx.save();
          pivots.slice(-8).forEach(pt => {
            const px = t2x(pt.time), py = p2y(pt.price);
            if (px === null || py === null || px < 0 || px > plotRight) return;
            ctx.strokeStyle = `rgba(${theme.rgb}, ${(fl * 0.9).toFixed(2)})`;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(px, py, 4 + (1 - fl) * 14, 0, Math.PI * 2);
            ctx.stroke();
          });
          ctx.restore();
        }

        ctx.save();
        ctx.globalAlpha = boxAlpha;

        // Green TP rectangle
        const tpTop = Math.min(yEntry, yTP);
        const tpH = Math.max(4, Math.abs(yEntry - yTP));
        ctx.fillStyle = 'rgba(16, 185, 129, 0.20)';
        ctx.fillRect(boxX, tpTop, boxW, tpH);
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(boxX, tpTop, boxW, tpH);

        // Red SL rectangle
        const slTop = Math.min(yEntry, ySL);
        const slH = Math.max(4, Math.abs(yEntry - ySL));
        ctx.fillStyle = 'rgba(239, 68, 68, 0.20)';
        ctx.fillRect(boxX, slTop, boxW, slH);
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(boxX, slTop, boxW, slH);

        // Animated curved projected path (Entry -> TP) vẽ chạy mượt theo easeOut + mũi tên
        const p0x = boxX + 8, p0y = yEntry;
        const p1x = boxX + boxW * 0.42, p1y = (yEntry + yTP) * 0.5;
        const p2x = boxX + boxW * 0.80, p2y_t = yTP;
        const steps = 28;
        const maxU = Math.max(0.05, easeOut);

        ctx.save();
        ctx.strokeStyle = theme.hex;
        ctx.shadowColor = theme.hex;
        ctx.shadowBlur = 8;
        ctx.lineWidth = 2.2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        let tipX = p0x, tipY = p0y, prevX = p0x, prevY = p0y;
        for (let k = 0; k <= steps; k++) {
          const u = (k / steps) * maxU;
          const inv = 1 - u;
          const x = inv * inv * p0x + 2 * inv * u * p1x + u * u * p2x;
          const y = inv * inv * p0y + 2 * inv * u * p1y + u * u * p2y_t;
          if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          if (k === steps - 1) { prevX = x; prevY = y; }
          if (k === steps) { tipX = x; tipY = y; }
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Glowing arrowhead tại đầu đường dự phóng
        const ang = Math.atan2(tipY - prevY, tipX - prevX);
        const head = 8;
        ctx.fillStyle = theme.hex;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - head * Math.cos(ang - 0.48), tipY - head * Math.sin(ang - 0.48));
        ctx.lineTo(tipX - head * Math.cos(ang + 0.48), tipY - head * Math.sin(ang + 0.48));
        ctx.closePath();
        ctx.fill();

        // Mốc TP1 trung gian nếu khác TP2
        if (yTP1 !== null && Math.abs(yTP1 - yTP) > 10 && easeOut > 0.55) {
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.7)';
          ctx.setLineDash([3, 3]);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(boxX, yTP1);
          ctx.lineTo(boxX + boxW, yTP1);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = '700 9px "JetBrains Mono", monospace';
          ctx.fillStyle = '#6ee7b7';
          ctx.textAlign = 'right';
          ctx.fillText(`TP1 ${fmtPrice(aiScan.tp1, symbol)}`, boxX + boxW - 4, yTP1 - 3);
        }
        ctx.restore();

        // Vòng tròn nhịp thở (Entry Pulse) tại điểm Entry
        if (scanAnim && (animPhase === 'revealing' || animPhase === 'pulse')) {
          const pulseCycle = ((scanAnim.t || performance.now()) % 1200) / 1200;
          ctx.save();
          ctx.strokeStyle = `rgba(${theme.rgb}, ${(1 - pulseCycle).toFixed(2)})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(p0x, p0y, 4 + pulseCycle * 15, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = theme.hex;
          ctx.beginPath();
          ctx.arc(p0x, p0y, 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Pill helper
        const drawPill = (text, cx, cy, bg, border, fg) => {
          ctx.font = '700 10px "JetBrains Mono", monospace';
          const tw = ctx.measureText(text).width + 14;
          const th = 19;
          ctx.fillStyle = bg;
          ctx.fillRect(cx - tw / 2, cy - th / 2, tw, th);
          ctx.strokeStyle = border;
          ctx.lineWidth = 1;
          ctx.strokeRect(cx - tw / 2, cy - th / 2, tw, th);
          ctx.fillStyle = fg;
          ctx.textAlign = 'center';
          ctx.fillText(text, cx, cy + 3.5);
        };

        const rrStr = aiScan.rr ? ` · R:R ${Number(aiScan.rr).toFixed(2)}` : '';
        drawPill(`${aiScan.order_type || aiScan.direction} @ ${fmtPrice(aiScan.entry, symbol)}${rrStr}`, boxX + boxW / 2, yEntry, '#0f172a', '#22c55e', '#e2e8f0');
        drawPill(`TP @ ${fmtPrice(aiScan.tp2 || aiScan.tp1, symbol)}`, boxX + boxW / 2, yTP - (yTP < yEntry ? 12 : -12), '#064e3b', '#10b981', '#a7f3d0');
        drawPill(`SL @ ${fmtPrice(aiScan.sl, symbol)}`, boxX + boxW / 2, ySL + (ySL > yEntry ? 12 : -12), '#7f1d1d', '#ef4444', '#fecaca');
        ctx.restore();
      }
    }

    // 6) HIỆU ỨNG RADAR LASER SWEEP (chạy mượt 60fps trong lúc chờ AI Scan)
    if (scanAnim && scanAnim.phase === 'scanning') {
      const theme = MODE_THEMES[scanAnim.mode] || MODE_THEMES.swing;
      const nowMs = scanAnim.t || performance.now();
      const period = 1600; // 1.6s mỗi lượt quét
      const rawPhase = ((nowMs - (scanAnim.startTime || nowMs)) % (period * 2)) / period;
      const posFrac = rawPhase <= 1 ? rawPhase : 2 - rawPhase; // ping-pong 0 -> 1 -> 0
      const movingRight = rawPhase <= 1;
      const beamX = Math.max(4, Math.min(plotRight - 4, posFrac * plotRight));
      const trailW = 95;

      ctx.save();
      // Dải sáng gradient phía sau tia laser
      const gStart = movingRight ? Math.max(0, beamX - trailW) : Math.min(plotRight, beamX + trailW);
      const grad = ctx.createLinearGradient(gStart, 0, beamX, 0);
      grad.addColorStop(0, `rgba(${theme.rgb}, 0)`);
      grad.addColorStop(0.75, `rgba(${theme.rgb}, 0.14)`);
      grad.addColorStop(1, `rgba(${theme.rgb}, 0.36)`);
      ctx.fillStyle = grad;
      ctx.fillRect(Math.min(gStart, beamX), 0, Math.abs(beamX - gStart), height);

      // Tia laser chính phát sáng
      ctx.strokeStyle = theme.hex;
      ctx.shadowColor = theme.hex;
      ctx.shadowBlur = 14;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(beamX, 0);
      ctx.lineTo(beamX, height);
      ctx.stroke();

      // Vạch lưới nhỏ dọc theo tia laser
      ctx.shadowBlur = 0;
      ctx.strokeStyle = `rgba(${theme.rgb}, 0.55)`;
      ctx.lineWidth = 1;
      for (let y = 24; y < height - 20; y += 36) {
        ctx.beginPath();
        ctx.moveTo(beamX - 5, y);
        ctx.lineTo(beamX + 5, y);
        ctx.stroke();
      }

      // Chớp sáng Pivot mỗi khi tia laser đi ngang qua
      if (pivots && pivots.length) {
        pivots.slice(-14).forEach(pt => {
          const px = t2x(pt.time), py = p2y(pt.price);
          if (px === null || py === null || px < 0 || px > plotRight) return;
          const dist = Math.abs(px - beamX);
          if (dist < 55) {
            const intensity = 1 - dist / 55;
            ctx.strokeStyle = `rgba(${theme.rgb}, ${(intensity * 0.95).toFixed(2)})`;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(px, py, 5 + (1 - intensity) * 10, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fillStyle = theme.hex;
            ctx.beginPath();
            ctx.arc(px, py, 3, 0, Math.PI * 2);
            ctx.fill();
          }
        });
      }

      // HUD trạng thái quét phía trên biểu đồ
      const hudTxt = `📡 AI RADAR ĐANG QUÉT ${theme.label} · ${symbol}...`;
      ctx.font = '700 11px "Space Grotesk", sans-serif';
      const tw = ctx.measureText(hudTxt).width + 24;
      const hx = Math.max(12, plotRight / 2 - tw / 2);
      const hy = 14;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.fillRect(hx, hy, tw, 26);
      ctx.strokeStyle = theme.hex;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(hx, hy, tw, 26);
      ctx.fillStyle = theme.hex;
      ctx.textAlign = 'center';
      ctx.fillText(hudTxt, hx + tw / 2, hy + 17);
      ctx.restore();
    }
  }

  global.ChartEngine = {
    decimalsFor,
    fmtPrice,
    calcATR,
    calcRollingVWAP,
    calcVolumeProfile,
    calcBoxes,
    calcPivotsAndQM,
    evaluateSetupMatrix,
    buildLocalScanFallback,
    drawChartOverlay,
  };
})(window);
