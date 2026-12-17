import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  GestureResponderEvent,
  Image,
  LayoutChangeEvent,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Svg, {
  Circle,
  Defs,
  Line,
  LinearGradient,
  Polygon,
  Polyline,
  Stop,
  Text as SvgText,
} from 'react-native-svg';

// 請改成你電腦在區網的 IPv4 位址（在 Windows 終端機輸入 ipconfig 可查看）
const LAN_IP = '192.168.1.123';
const API_BASE_URL =
  Platform.OS === 'android'
    ? 'http://10.0.2.2:3001'
    : Platform.OS === 'ios'
      ? `http://${LAN_IP}:3001`
      : process.env.EXPO_PUBLIC_API_URL || 'http://localhost:3001';

// 請將 Logo 圖檔放置於 mobile/assets/bulldog-boss-logo.png
const BRAND_LOGO = require('./assets/bulldog-boss-logo.png');

type RangeKey = 'all' | 'oneWeek' | 'oneMonth' | 'threeMonths';
type GradeOption = 'PSA 10' | 'PSA 9';

type CardItem = {
  id: string;
  name_en?: string;
  name_ja?: string;
  name_zh?: string;
  card_number?: string;
  language?: string;
  image_url?: string;
  rank?: number;
};

type PriceRecord = {
  source: string;
  grade: GradeOption | string;
  rangeKey?: RangeKey;
  isTradeRecord?: boolean;
  conditionLabel?: string;
  priceText: string;
  twdText: string;
  date: string;
  quantity?: number;
  soldTimeText?: string;
  soldAtMs?: number;
  jpyPrice?: number | null;
  twdPrice?: number | null;
};

type ChartPoint = {
  tsMs: number;
  displayTsMs: number;
  dayKey: string;
  value: number;
  jpy: number;
  twd: number;
};

const RANGE_TABS: Array<{ key: RangeKey; label: string }> = [
  { key: 'all', label: 'すべて' },
  { key: 'oneWeek', label: '1週間' },
  { key: 'oneMonth', label: '1ヶ月' },
  { key: 'threeMonths', label: '3ヶ月' },
];

const GRADE_OPTIONS: GradeOption[] = ['PSA 10', 'PSA 9'];
const QUICK_KEYWORDS = ['夢幻', '噴火龍', '皮卡丘', '月亮伊布'];
const TOKYO_TZ = 'Asia/Tokyo';
const ONE_DAY_MS = 24 * 3600 * 1000;

function parseNumberFromText(text?: string): number {
  if (!text) return 0;
  const cleaned = text.replace(/[^0-9.]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function sanitizeMs(rawMs: number, nowMs: number): number {
  if (!Number.isFinite(rawMs) || rawMs <= 0) return nowMs;
  let ms = rawMs < 1e12 ? rawMs * 1000 : rawMs;
  if (ms > 1e14) ms = Math.floor(ms / 1000);
  const maxAllowed = nowMs + ONE_DAY_MS;
  return ms > maxAllowed ? nowMs : ms;
}

function parseTimestampMs(rec: PriceRecord, nowMs: number): number | null {
  if (typeof rec.soldAtMs === 'number' && Number.isFinite(rec.soldAtMs) && rec.soldAtMs > 0) {
    return sanitizeMs(rec.soldAtMs, nowMs);
  }
  const raw = `${rec.soldTimeText || ''} ${rec.date || ''}`;
  const ymd = raw.match(/(20\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (ymd) {
    const iso = `${ymd[1]}-${String(Number(ymd[2])).padStart(2, '0')}-${String(
      Number(ymd[3])
    ).padStart(2, '0')}T00:00:00+09:00`;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return sanitizeMs(ms, nowMs);
  }
  const minMatch = raw.match(/(\d+)\s*分前/);
  if (minMatch?.[1]) return nowMs - Number(minMatch[1]) * 60 * 1000;

  const hr = raw.match(/(\d+)\s*時間前/);
  if (hr?.[1]) return nowMs - Number(hr[1]) * 3600 * 1000;

  const day = raw.match(/(\d+)\s*日前/);
  if (day?.[1]) return nowMs - Number(day[1]) * ONE_DAY_MS;

  return null;
}

function getTokyoParts(ms: number): {
  year: string;
  month: string;
  day: string;
  weekday: string;
} {
  const d = new Date(ms);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TOKYO_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);

  const jpWeekday = new Intl.DateTimeFormat('ja-JP', {
    timeZone: TOKYO_TZ,
    weekday: 'short',
  }).format(d);

  return {
    year: parts.find((p) => p.type === 'year')?.value || '2026',
    month: parts.find((p) => p.type === 'month')?.value || '01',
    day: parts.find((p) => p.type === 'day')?.value || '01',
    weekday: jpWeekday.replace(/[()]/g, ''),
  };
}

function formatAxisDate(ms: number): string {
  const { month, day } = getTokyoParts(ms);
  return `${month}/${day}`;
}

function formatFloatingTooltipDate(ms: number): string {
  const { year, month, day, weekday } = getTokyoParts(ms);
  return `${year}/${month}/${day}(${weekday})`;
}

function formatFullTokyoDate(ms: number): string {
  const { year, month, day } = getTokyoParts(ms);
  return `${year}/${month}/${day}`;
}

function buildSnkrStyleAxis(
  minVal: number,
  maxVal: number
): { axisMin: number; axisMax: number; ticks: number[] } {
  if (!Number.isFinite(maxVal) || maxVal <= 0) {
    return { axisMin: 0, axisMax: 40000, ticks: [40000, 30000, 20000, 10000] };
  }

  let step = 40000;
  let startBase = 20000;

  if (maxVal <= 5000) {
    step = 1000;
    startBase = 500;
  } else if (maxVal <= 15000) {
    step = 3000;
    startBase = 1500;
  } else if (maxVal <= 30000) {
    step = 6000;
    startBase = 3000;
  } else if (maxVal <= 60000) {
    step = 15000;
    startBase = 7500;
  } else if (maxVal <= 160000) {
    step = 40000;
    startBase = 20000;
  } else if (maxVal <= 320000) {
    step = 80000;
    startBase = 40000;
  } else {
    step = Math.ceil(maxVal / 4 / 50000) * 50000;
    startBase = Math.floor(step / 2);
  }

  const effectiveMin = minVal > 0 && minVal < startBase ? 0 : startBase;
  let topTick = effectiveMin + step;
  while (topTick < maxVal) {
    topTick += step;
  }

  const ascTicks: number[] = [];
  for (let v = effectiveMin; v <= topTick; v += step) {
    ascTicks.push(v);
  }
  if (ascTicks.length < 2) {
    ascTicks.push(effectiveMin + step);
  }

  const axisMin = ascTicks[0];
  const axisMax = ascTicks[ascTicks.length - 1];
  const ticks = [...ascTicks].reverse();

  return { axisMin, axisMax, ticks };
}

function formatRecentTradeTime(rec: PriceRecord, nowMs = Date.now()): string {
  if (typeof rec.soldAtMs === 'number' && Number.isFinite(rec.soldAtMs) && rec.soldAtMs > 0) {
    const ms = sanitizeMs(rec.soldAtMs, nowMs);
    const diffMins = Math.floor((nowMs - ms) / (1000 * 60));
    if (diffMins < 60) return `${Math.max(1, diffMins)}分前`;
    const diffHours = Math.floor((nowMs - ms) / (1000 * 60 * 60));
    if (diffHours < 24) return `${Math.max(1, diffHours)}小時前`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return `${diffDays}日前`;
    return formatFullTokyoDate(ms);
  }

  const raw = `${rec.soldTimeText || ''} ${rec.date || ''}`;
  const minMatch = raw.match(/(\d+)\s*分前/);
  if (minMatch?.[1]) {
    return `${Math.max(1, Number(minMatch[1]))}分前`;
  }

  const hrMatch = raw.match(/(\d+)\s*時間前/);
  if (hrMatch?.[1]) {
    const hrs = Number(hrMatch[1]);
    if (hrs < 24) return `${Math.max(1, hrs)}小時前`;
    const days = Math.floor(hrs / 24);
    if (days < 7) return `${days}日前`;
    return formatFullTokyoDate(nowMs - hrs * 3600 * 1000);
  }

  const dayMatch = raw.match(/(\d+)\s*日前/);
  if (dayMatch?.[1]) {
    const days = Number(dayMatch[1]);
    if (days < 7) return `${days}日前`;
    return formatFullTokyoDate(nowMs - days * ONE_DAY_MS);
  }

  const ymdMatch = raw.match(/(20\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (ymdMatch) {
    return `${ymdMatch[1]}/${String(Number(ymdMatch[2])).padStart(2, '0')}/${String(
      Number(ymdMatch[3])
    ).padStart(2, '0')}`;
  }

  return '1小時前';
}

export default function App() {
  const [searchQuery, setSearchQuery] = useState('');
  const [cards, setCards] = useState<CardItem[]>([]);
  const [rankingCards, setRankingCards] = useState<CardItem[]>([]);
  const [loadingCards, setLoadingCards] = useState(false);
  const [loadingRanking, setLoadingRanking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedCard, setSelectedCard] = useState<CardItem | null>(null);
  const [selectedGrade, setSelectedGrade] = useState<GradeOption>('PSA 10');
  const [selectedRange, setSelectedRange] = useState<RangeKey>('all');
  const [records, setRecords] = useState<PriceRecord[]>([]);
  const [loadingPrices, setLoadingPrices] = useState(false);
  const [chartCurrency, setChartCurrency] = useState<'JPY' | 'TWD'>('JPY');
  const [plotWidth, setPlotWidth] = useState<number>(280);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const animOpacity = useRef(new Animated.Value(0.3)).current;
  const animTranslateY = useRef(new Animated.Value(16)).current;

  const playEntranceAnim = () => {
    animOpacity.setValue(0.3);
    animTranslateY.setValue(16);
    Animated.parallel([
      Animated.timing(animOpacity, {
        toValue: 1,
        duration: 420,
        useNativeDriver: true,
      }),
      Animated.spring(animTranslateY, {
        toValue: 0,
        friction: 8,
        tension: 75,
        useNativeDriver: true,
      }),
    ]).start();
  };

  useEffect(() => {
    playEntranceAnim();
    fetchCards('');
    fetchRanking();
  }, []);

  useEffect(() => {
    setHoverIndex(null);
  }, [selectedRange, selectedGrade, chartCurrency, selectedCard]);

  const fetchCards = async (q: string) => {
    setLoadingCards(true);
    setErrorMsg(null);
    try {
      const url = `${API_BASE_URL}/api/cards?q=${encodeURIComponent(q.trim())}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const list = Array.isArray(json?.data) ? json.data : [];
      setCards(list);
      return list;
    } catch {
      setCards([]);
      setErrorMsg(`無法連線至後端（${API_BASE_URL}），請確認伺服器已啟動且區網 IP 正確`);
      return [];
    } finally {
      setLoadingCards(false);
    }
  };

  const fetchRanking = async () => {
    setLoadingRanking(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ranking`);
      if (res.ok) {
        const json = await res.json();
        const list = Array.isArray(json?.data)
          ? json.data
          : Array.isArray(json?.ranking)
            ? json.ranking
            : [];
        if (list.length > 0) {
          setRankingCards(list.slice(0, 8));
          setLoadingRanking(false);
          return;
        }
      }
    } catch {
      // 若後端尚未實作 /api/ranking，改由 /api/cards 整理熱門排行
    }

    try {
      const res = await fetch(`${API_BASE_URL}/api/cards?q=`);
      if (res.ok) {
        const json = await res.json();
        const allList: CardItem[] = Array.isArray(json?.data) ? json.data : [];
        const sorted = [...allList].sort((a, b) => {
          if (typeof a.rank === 'number' && typeof b.rank === 'number') {
            return a.rank - b.rank;
          }
          return 0;
        });
        setRankingCards(sorted.slice(0, 8));
      }
    } catch {
      setRankingCards([]);
    } finally {
      setLoadingRanking(false);
    }
  };

  const handleGoHome = () => {
    setSelectedCard(null);
    setRecords([]);
    setHoverIndex(null);
    setErrorMsg(null);
    setSearchQuery('');
    playEntranceAnim();
    fetchCards('');
    if (rankingCards.length === 0) {
      fetchRanking();
    }
  };

  const fetchCardPrices = async (cardId: string, showSpinner = true) => {
    if (showSpinner) setLoadingPrices(true);
    setErrorMsg(null);
    try {
      const url = `${API_BASE_URL}/api/cards/${encodeURIComponent(cardId)}/prices?grade=ALL`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const list = Array.isArray(json?.records) ? json.records : [];
      setRecords(list);
    } catch {
      setRecords([]);
      setErrorMsg(`取得報價失敗，請檢查後端連線（${API_BASE_URL}）`);
    } finally {
      if (showSpinner) setLoadingPrices(false);
    }
  };

  const handleSelectCard = (card: CardItem) => {
    setSelectedCard(card);
    setSelectedGrade('PSA 10');
    setSelectedRange('all');
    setRecords([]);
    playEntranceAnim();
    fetchCardPrices(card.id, true);
  };

  const handleSelectGrade = (grade: GradeOption) => {
    setSelectedGrade(grade);
    if (selectedCard && records.length === 0) {
      fetchCardPrices(selectedCard.id, true);
    }
  };

  const handleQuickKeyword = (kw: string) => {
    setSearchQuery(kw);
    fetchCards(kw);
  };

  const handlePlotLayout = (e: LayoutChangeEvent) => {
    const w = Math.floor(e.nativeEvent.layout.width);
    if (w > 40 && w !== plotWidth) {
      setPlotWidth(w);
    }
  };

  const recentThreeRecords = useMemo(() => {
    const nowMs = Date.now();
    const gradeFiltered = records.filter((r) => r.grade === selectedGrade);
    const tradesOnly = gradeFiltered.filter((r) => r.isTradeRecord === true);
    const pool = tradesOnly.length > 0 ? tradesOnly : gradeFiltered;

    return [...pool]
      .sort((a, b) => {
        const tsA = parseTimestampMs(a, nowMs) ?? 0;
        const tsB = parseTimestampMs(b, nowMs) ?? 0;
        return tsB - tsA;
      })
      .slice(0, 3);
  }, [records, selectedGrade]);

  const latestTradeDisplay = useMemo(() => {
    const firstTrade = recentThreeRecords[0];
    if (!firstTrade) return '-';
    const jpy =
      typeof firstTrade.jpyPrice === 'number' && firstTrade.jpyPrice > 0
        ? firstTrade.jpyPrice
        : parseNumberFromText(firstTrade.priceText);
    const twd =
      typeof firstTrade.twdPrice === 'number' && firstTrade.twdPrice > 0
        ? firstTrade.twdPrice
        : parseNumberFromText(firstTrade.twdText);

    if (chartCurrency === 'JPY') {
      if (jpy > 0) return `¥${Math.round(jpy).toLocaleString()}`;
      return firstTrade.priceText || '-';
    }
    if (twd > 0) return `NT$${Math.round(twd).toLocaleString()}`;
    return firstTrade.twdText || '-';
  }, [recentThreeRecords, chartCurrency]);

  const { seriesPoints, stats, axis, xAxisTicks } = useMemo(() => {
    const nowMs = Date.now();
    const gradeFiltered = records.filter((r) => r.grade === selectedGrade);
    const chartRecords = gradeFiltered.filter((r) => r.isTradeRecord !== true);
    const baseChartPool = chartRecords.length > 0 ? chartRecords : gradeFiltered;

    // 優先使用該區間專屬的走勢序列（例如 oneWeek / oneMonth / threeMonths / all）
    const rangeMatched = baseChartPool.filter((r) => r.rangeKey === selectedRange);
    let candidateList: PriceRecord[] = [];

    if (rangeMatched.length > 0) {
      candidateList = rangeMatched;
    } else if (selectedRange === 'all') {
      candidateList = baseChartPool;
    } else {
      const daysMap: Record<Exclude<RangeKey, 'all'>, number> = {
        oneWeek: 7,
        oneMonth: 30,
        threeMonths: 90,
      };
      const allTimestamps = baseChartPool
        .map((r) => parseTimestampMs(r, nowMs))
        .filter((ts): ts is number => ts !== null);
      const maxSeriesTs = allTimestamps.length > 0 ? Math.max(...allTimestamps) : nowMs;
      const cutoff = maxSeriesTs - daysMap[selectedRange] * ONE_DAY_MS;
      candidateList = baseChartPool.filter((r) => {
        const ts = parseTimestampMs(r, nowMs);
        return ts !== null && ts >= cutoff;
      });
    }

    const rawPts: ChartPoint[] = [];
    for (let i = 0; i < candidateList.length; i++) {
      const rec = candidateList[i];
      const parsedTs = parseTimestampMs(rec, nowMs);
      if (parsedTs === null) continue;
      const displayTsMs = Math.max(0, parsedTs - ONE_DAY_MS);
      const dayKey = formatFullTokyoDate(displayTsMs);
      const jpy =
        typeof rec.jpyPrice === 'number' && rec.jpyPrice > 0
          ? rec.jpyPrice
          : parseNumberFromText(rec.priceText);
      const twd =
        typeof rec.twdPrice === 'number' && rec.twdPrice > 0
          ? rec.twdPrice
          : parseNumberFromText(rec.twdText);
      const value = chartCurrency === 'JPY' ? jpy : twd;
      if (!value || value <= 0) continue;
      rawPts.push({ tsMs: parsedTs, displayTsMs, dayKey, value, jpy, twd });
    }

    // 先由舊到新排序，再依日期去重，確保最左邊永遠是最舊日期、最右邊永遠是最新日期
    rawPts.sort((a, b) => a.tsMs - b.tsMs);
    const dedupByDayMap = new Map<string, ChartPoint>();
    for (const pt of rawPts) {
      dedupByDayMap.set(pt.dayKey, pt);
    }
    const dailyPts = Array.from(dedupByDayMap.values()).sort((a, b) => a.tsMs - b.tsMs);

    const vals = dailyPts.map((p) => p.value);
    const latestVal = vals.length > 0 ? vals[vals.length - 1] : 0;
    const maxVal = vals.length > 0 ? Math.max(...vals) : 0;
    const minVal = vals.length > 0 ? Math.min(...vals) : 0;
    const avgVal =
      vals.length > 0 ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;

    const snkrAxis = buildSnkrStyleAxis(minVal, maxVal);

    const ticks: Array<{ ratio: number; label: string }> = [];
    if (dailyPts.length === 1) {
      ticks.push({ ratio: 0.5, label: formatAxisDate(dailyPts[0].displayTsMs) });
    } else if (dailyPts.length > 1) {
      const sampleCount = Math.min(5, dailyPts.length);
      const seenLabels = new Set<string>();
      for (let s = 0; s < sampleCount; s++) {
        const idx =
          sampleCount === 1
            ? 0
            : Math.round((s / (sampleCount - 1)) * (dailyPts.length - 1));
        const ratio = idx / (dailyPts.length - 1);
        const lbl = formatAxisDate(dailyPts[idx].displayTsMs);
        if (!seenLabels.has(lbl)) {
          seenLabels.add(lbl);
          ticks.push({ ratio, label: lbl });
        }
      }
    }

    return {
      seriesPoints: dailyPts,
      stats: { latestVal, maxVal, minVal, avgVal },
      axis: snkrAxis,
      xAxisTicks: ticks,
    };
  }, [records, selectedGrade, selectedRange, chartCurrency]);

  const formatMoney = (val: number) => {
    if (!val) return '-';
    return chartCurrency === 'JPY'
      ? `¥${Math.round(val).toLocaleString()}`
      : `NT$${Math.round(val).toLocaleString()}`;
  };

  const SVG_HEIGHT = 192;
  const PLOT_TOP = 14;
  const PLOT_BOTTOM = 162;
  const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP;

  const getX = (idx: number, total: number) => {
    if (total <= 1) return plotWidth / 2;
    return (idx / (total - 1)) * plotWidth;
  };

  const getY = (val: number) => {
    const span = Math.max(1, axis.axisMax - axis.axisMin);
    const ratio = (val - axis.axisMin) / span;
    const clamped = Math.max(0, Math.min(1, ratio));
    return PLOT_BOTTOM - clamped * PLOT_HEIGHT;
  };

  const updateHoverByTouchX = (touchX: number) => {
    if (seriesPoints.length === 0 || plotWidth <= 0) return;
    const clampedX = Math.max(0, Math.min(plotWidth, touchX));

    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < seriesPoints.length; i++) {
      const ptX = getX(i, seriesPoints.length);
      const dist = Math.abs(clampedX - ptX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }

    setHoverIndex((prev) => (prev === bestIdx ? prev : bestIdx));
  };

  const handleTouchMove = (e: GestureResponderEvent) => {
    updateHoverByTouchX(e.nativeEvent.locationX);
  };

  const { linePointsStr, areaPointsStr } = useMemo(() => {
    if (seriesPoints.length < 2) return { linePointsStr: '', areaPointsStr: '' };
    const coords = seriesPoints.map((pt, idx) => {
      const x = getX(idx, seriesPoints.length);
      const y = getY(pt.value);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const firstX = getX(0, seriesPoints.length).toFixed(1);
    const lastX = getX(seriesPoints.length - 1, seriesPoints.length).toFixed(1);
    const areaCoords = [
      `${firstX},${PLOT_BOTTOM}`,
      ...coords,
      `${lastX},${PLOT_BOTTOM}`,
    ];
    return {
      linePointsStr: coords.join(' '),
      areaPointsStr: areaCoords.join(' '),
    };
  }, [seriesPoints, axis.axisMin, axis.axisMax, plotWidth]);

  const activePoint =
    hoverIndex !== null && seriesPoints[hoverIndex] ? seriesPoints[hoverIndex] : null;
  const activeX =
    activePoint !== null && hoverIndex !== null
      ? getX(hoverIndex, seriesPoints.length)
      : null;
  const activeY = activePoint !== null ? getY(activePoint.value) : null;

  const TOOLTIP_W = 122;
  const tooltipLeft =
    activeX !== null
      ? Math.max(4, Math.min(Math.max(4, plotWidth - TOOLTIP_W - 4), activeX - TOOLTIP_W / 2))
      : 4;
  const tooltipTop =
    activeY !== null
      ? activeY < 62
        ? Math.min(PLOT_BOTTOM - 46, activeY + 12)
        : Math.max(6, activeY - 52)
      : 10;

  const isHomeView = !selectedCard && searchQuery.trim() === '';

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" />

      <Animated.View
        style={[
          styles.header,
          {
            opacity: animOpacity,
            transform: [{ translateY: animTranslateY }],
          },
        ]}
      >
        <View style={styles.brandGroup}>
          <View style={styles.brandLogoFrame}>
            <Image source={BRAND_LOGO} style={styles.brandLogoImg} resizeMode="cover" />
          </View>
          <View>
            <Text style={styles.headerTitle}>PokéSlab 日文卡行情</Text>
            <Text style={styles.headerSub}>PSA 鑑定卡價格查詢與比價</Text>
          </View>
        </View>

        <TouchableOpacity
          style={[styles.homeBtn, isHomeView && styles.homeBtnActive]}
          onPress={handleGoHome}
        >
          <Text style={[styles.homeBtnText, isHomeView && styles.homeBtnTextActive]}>
            首頁
          </Text>
        </TouchableOpacity>
      </Animated.View>

      <Animated.View
        style={{
          flex: 1,
          opacity: animOpacity,
          transform: [{ translateY: animTranslateY }],
        }}
      >
        <ScrollView contentContainerStyle={styles.scrollBody} keyboardShouldPersistTaps="handled">
          {!selectedCard ? (
            <>
              <View style={styles.heroPanel}>
                <Text style={styles.heroEyebrow}>PSA 10 / PSA 9 價格比價</Text>
                <Text style={styles.heroHeading}>探索日文版熱門成交走勢</Text>

                <View style={styles.searchBox}>
                  <TextInput
                    style={styles.searchInput}
                    placeholder="輸入名稱或卡號（例如：夢幻、噴火龍、皮卡丘）"
                    placeholderTextColor="#7A8BA8"
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    onSubmitEditing={() => fetchCards(searchQuery)}
                    returnKeyType="search"
                  />
                  <TouchableOpacity
                    style={styles.searchBtn}
                    onPress={() => fetchCards(searchQuery)}
                  >
                    <Text style={styles.searchBtnText}>查詢</Text>
                  </TouchableOpacity>
                </View>

                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.quickChipRow}
                >
                  {QUICK_KEYWORDS.map((kw) => {
                    const active = searchQuery.trim() === kw;
                    return (
                      <TouchableOpacity
                        key={kw}
                        style={[styles.quickChip, active && styles.quickChipActive]}
                        onPress={() => handleQuickKeyword(kw)}
                      >
                        <Text
                          style={[
                            styles.quickChipText,
                            active && styles.quickChipTextActive,
                          ]}
                        >
                          {kw}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>

              <View style={styles.rankingSection}>
                <View style={styles.listHeaderRow}>
                  <Text style={styles.listHeaderTitle}>熱門寶可夢 Ranking</Text>
                  <Text style={styles.listHeaderCount}>熱門榜單</Text>
                </View>

                {loadingRanking ? (
                  <View style={styles.rankingLoadingBox}>
                    <ActivityIndicator size="small" color="#2DD4BF" />
                    <Text style={styles.mutedText}>正在載入熱門排行...</Text>
                  </View>
                ) : rankingCards.length > 0 ? (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.rankingScroll}
                  >
                    {rankingCards.map((item, idx) => (
                      <TouchableOpacity
                        key={`rank-${item.id}-${idx}`}
                        style={styles.rankCard}
                        onPress={() => handleSelectCard(item)}
                      >
                        <View style={styles.rankTopRow}>
                          <View
                            style={[
                              styles.rankBadge,
                              idx === 0 && styles.rankBadgeGold,
                              idx === 1 && styles.rankBadgeSilver,
                              idx === 2 && styles.rankBadgeBronze,
                            ]}
                          >
                            <Text style={styles.rankBadgeText}>#{idx + 1}</Text>
                          </View>
                          <Text style={styles.rankCardNum}>#{item.card_number || '-'}</Text>
                        </View>

                        {item.image_url ? (
                          <Image source={{ uri: item.image_url }} style={styles.rankImg} />
                        ) : (
                          <View style={[styles.rankImg, styles.thumbPlaceholder]}>
                            <Text style={styles.mutedText}>卡面</Text>
                          </View>
                        )}

                        <Text style={styles.rankTitle} numberOfLines={1}>
                          {item.name_zh || item.name_ja || item.name_en}
                        </Text>
                        <Text style={styles.rankSub} numberOfLines={1}>
                          {item.name_ja || item.name_en || item.id}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                ) : null}
              </View>

              <View style={styles.listHeaderRow}>
                <Text style={styles.listHeaderTitle}>日文版卡池</Text>
                <Text style={styles.listHeaderCount}>{cards.length} 張卡片</Text>
              </View>

              {errorMsg ? (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{errorMsg}</Text>
                </View>
              ) : null}

              {loadingCards ? (
                <View style={styles.centerBox}>
                  <ActivityIndicator size="large" color="#14B8A6" />
                  <Text style={styles.mutedText}>正在載入日文版卡片...</Text>
                </View>
              ) : cards.length === 0 ? (
                <View style={styles.centerBox}>
                  <Text style={styles.mutedText}>尚無符合的日文版卡片，請輸入關鍵字查詢</Text>
                </View>
              ) : (
                <View style={styles.cardList}>
                  {cards.map((item) => (
                    <TouchableOpacity
                      key={item.id}
                      style={styles.cardRow}
                      onPress={() => handleSelectCard(item)}
                    >
                      {item.image_url ? (
                        <Image source={{ uri: item.image_url }} style={styles.thumbImg} />
                      ) : (
                        <View style={[styles.thumbImg, styles.thumbPlaceholder]}>
                          <Text style={styles.mutedText}>卡面</Text>
                        </View>
                      )}
                      <View style={styles.cardMeta}>
                        <View style={styles.badgeRow}>
                          <Text style={styles.numBadge}>#{item.card_number || '-'}</Text>
                          <Text style={styles.jpBadge}>日文版</Text>
                        </View>
                        <Text style={styles.cardTitle} numberOfLines={1}>
                          {item.name_zh || item.name_ja || item.name_en}
                        </Text>
                        <Text style={styles.cardSub} numberOfLines={1}>
                          {item.name_ja || item.name_en || item.id}
                        </Text>
                      </View>
                      <View style={styles.chevronCircle}>
                        <Text style={styles.chevronText}>›</Text>
                      </View>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </>
          ) : (
            <>
              <View style={styles.detailActionBar}>
                <TouchableOpacity
                  style={styles.backBtn}
                  onPress={() => {
                    setSelectedCard(null);
                    setRecords([]);
                    setErrorMsg(null);
                    playEntranceAnim();
                  }}
                >
                  <Text style={styles.backBtnText}>← 回到卡片列表</Text>
                </TouchableOpacity>

                <TouchableOpacity style={styles.backHomeInlineBtn} onPress={handleGoHome}>
                  <Text style={styles.backHomeInlineText}>回到首頁</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.detailCard}>
                {selectedCard.image_url ? (
                  <Image source={{ uri: selectedCard.image_url }} style={styles.detailImg} />
                ) : null}
                <View style={styles.detailInfo}>
                  <View style={styles.badgeRow}>
                    <Text style={styles.numBadge}>卡號 {selectedCard.card_number || '-'}</Text>
                    <Text style={styles.jpBadge}>日文版</Text>
                  </View>
                  <Text style={styles.detailTitle}>
                    {selectedCard.name_zh || selectedCard.name_ja || selectedCard.name_en}
                  </Text>
                  <Text style={styles.detailSub}>{selectedCard.name_ja || selectedCard.name_en}</Text>

                  <View style={styles.metricStrip}>
                    <View style={styles.metricBox}>
                      <Text style={styles.metricLabel}>最新成交</Text>
                      <Text style={styles.metricVal}>
                        {loadingPrices ? '查詢中...' : latestTradeDisplay}
                      </Text>
                    </View>
                    <View style={styles.metricBox}>
                      <Text style={styles.metricLabel}>區間均價</Text>
                      <Text style={styles.metricVal}>
                        {loadingPrices ? '查詢中...' : formatMoney(stats.avgVal)}
                      </Text>
                    </View>
                  </View>
                </View>
              </View>

              <Text style={styles.sectionHeading}>1. 選擇鑑定等級</Text>
              <View style={styles.gradeRow}>
                {GRADE_OPTIONS.map((g) => {
                  const active = selectedGrade === g;
                  return (
                    <TouchableOpacity
                      key={g}
                      style={[styles.gradePill, active && styles.gradePillActive]}
                      onPress={() => handleSelectGrade(g)}
                    >
                      <Text style={[styles.gradeText, active && styles.gradeTextActive]}>
                        {g}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {errorMsg ? (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{errorMsg}</Text>
                </View>
              ) : null}

              {loadingPrices ? (
                <View style={styles.centerBox}>
                  <ActivityIndicator size="large" color="#14B8A6" />
                  <Text style={styles.mutedText}>正在載入 PSA 相場走勢...</Text>
                </View>
              ) : (
                <>
                  <View style={styles.chartSection}>
                    <View style={styles.chartTopRow}>
                      <Text style={styles.sectionHeading}>2. 売買相場</Text>
                      <View style={styles.currSwitch}>
                        {(['JPY', 'TWD'] as const).map((cur) => (
                          <TouchableOpacity
                            key={cur}
                            style={[styles.currBtn, chartCurrency === cur && styles.currBtnActive]}
                            onPress={() => setChartCurrency(cur)}
                          >
                            <Text
                              style={[
                                styles.currText,
                                chartCurrency === cur && styles.currTextActive,
                              ]}
                            >
                              {cur === 'JPY' ? '日幣' : '台幣'}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </View>

                    <View style={styles.rangeBar}>
                      {RANGE_TABS.map((tab) => {
                        const active = selectedRange === tab.key;
                        return (
                          <TouchableOpacity
                            key={tab.key}
                            style={[styles.rangeBtn, active && styles.rangeBtnActive]}
                            onPress={() => setSelectedRange(tab.key)}
                          >
                            <Text style={[styles.rangeText, active && styles.rangeTextActive]}>
                              {tab.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>

                    {seriesPoints.length === 0 ? (
                      <View style={styles.centerBox}>
                        <Text style={styles.mutedText}>
                          此區間尚無 {selectedGrade} 走勢資料，請切換其他區間
                        </Text>
                      </View>
                    ) : (
                      <View style={styles.chartFrame}>
                        <View style={styles.yPriceCol}>
                          {axis.ticks.map((tVal, idx) => (
                            <Text key={`yt-${tVal}-${idx}`} style={styles.scaleLabel}>
                              {tVal.toLocaleString()}
                            </Text>
                          ))}
                        </View>

                        <View
                          style={styles.plotContainer}
                          onLayout={handlePlotLayout}
                          onStartShouldSetResponder={() => true}
                          onMoveShouldSetResponder={() => true}
                          onResponderGrant={handleTouchMove}
                          onResponderMove={handleTouchMove}
                          onResponderRelease={() => setHoverIndex(null)}
                          onResponderTerminate={() => setHoverIndex(null)}
                        >
                          <Svg width={plotWidth} height={SVG_HEIGHT}>
                            <Defs>
                              <LinearGradient id="snkrAreaGrad" x1="0" y1="0" x2="0" y2="1">
                                <Stop offset="0%" stopColor="#14B8A6" stopOpacity={0.55} />
                                <Stop offset="100%" stopColor="#14B8A6" stopOpacity={0.03} />
                              </LinearGradient>
                            </Defs>

                            {axis.ticks.map((tVal, idx) => {
                              const ratio =
                                axis.ticks.length <= 1 ? 0 : idx / (axis.ticks.length - 1);
                              const y = PLOT_TOP + ratio * PLOT_HEIGHT;
                              return (
                                <Line
                                  key={`gl-${tVal}-${idx}`}
                                  x1={0}
                                  y1={y}
                                  x2={plotWidth}
                                  y2={y}
                                  stroke={idx === axis.ticks.length - 1 ? '#334155' : '#1E293B'}
                                  strokeWidth={idx === axis.ticks.length - 1 ? 1.2 : 1}
                                />
                              );
                            })}

                            {areaPointsStr ? (
                              <Polygon points={areaPointsStr} fill="url(#snkrAreaGrad)" />
                            ) : null}

                            {linePointsStr ? (
                              <Polyline
                                points={linePointsStr}
                                fill="none"
                                stroke="#14B8A6"
                                strokeWidth={2}
                              />
                            ) : null}

                            {activeX !== null && activeY !== null ? (
                              <>
                                <Line
                                  x1={activeX}
                                  y1={PLOT_TOP}
                                  x2={activeX}
                                  y2={PLOT_BOTTOM}
                                  stroke="#94A3B8"
                                  strokeWidth={1}
                                  strokeDasharray="3,3"
                                />
                                <Circle
                                  cx={activeX}
                                  cy={activeY}
                                  r={5.5}
                                  fill="#0F172A"
                                  stroke="#2DD4BF"
                                  strokeWidth={2.2}
                                />
                              </>
                            ) : null}

                            {xAxisTicks.map((tk, idx) => {
                              const pad = 12;
                              const usableW = Math.max(20, plotWidth - pad * 2);
                              const x = pad + usableW * tk.ratio;
                              const anchor =
                                xAxisTicks.length === 1
                                  ? 'middle'
                                  : idx === 0
                                    ? 'start'
                                    : idx === xAxisTicks.length - 1
                                      ? 'end'
                                      : 'middle';
                              return (
                                <SvgText
                                  key={`xt-${idx}`}
                                  x={x}
                                  y={SVG_HEIGHT - 6}
                                  fill="#94A3B8"
                                  fontSize={9.5}
                                  fontWeight="600"
                                  textAnchor={anchor}
                                >
                                  {tk.label}
                                </SvgText>
                              );
                            })}
                          </Svg>

                          {activePoint ? (
                            <View
                              pointerEvents="none"
                              style={[
                                styles.floatingTooltip,
                                {
                                  width: TOOLTIP_W,
                                  left: tooltipLeft,
                                  top: tooltipTop,
                                },
                              ]}
                            >
                              <Text style={styles.floatingDate}>
                                {formatFloatingTooltipDate(activePoint.displayTsMs)}
                              </Text>
                              <Text style={styles.floatingPrice}>
                                {formatMoney(activePoint.value)}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </View>
                    )}
                  </View>

                  <Text style={styles.sectionHeading}>3. 最近 3 筆成交</Text>
                  {recentThreeRecords.length === 0 ? (
                    <View style={styles.centerBox}>
                      <Text style={styles.mutedText}>尚無 {selectedGrade} 成交明細</Text>
                    </View>
                  ) : (
                    <View style={styles.recentThreeList}>
                      {recentThreeRecords.map((rec, idx) => {
                        const timeDisplay = formatRecentTradeTime(rec);
                        return (
                          <View key={`recent-${idx}`} style={styles.recentCard}>
                            <View style={styles.recentTop}>
                              <View style={styles.recentBadgeRow}>
                                <Text style={styles.recentGrade}>{rec.grade}</Text>
                                <View style={styles.timePill}>
                                  <Text style={styles.timePillText}>{timeDisplay}</Text>
                                </View>
                              </View>
                              <Text style={styles.recentQty}>
                                {rec.quantity && rec.quantity > 0 ? `${rec.quantity} 枚` : '1 枚'}
                              </Text>
                            </View>
                            <View style={styles.recentPriceRow}>
                              <Text style={styles.recentTwd}>{rec.twdText}</Text>
                              <Text style={styles.recentJpy}>{rec.priceText}</Text>
                            </View>
                            <Text style={styles.recentMeta}>{rec.date}</Text>
                          </View>
                        );
                      })}
                    </View>
                  )}
                </>
              )}
            </>
          )}
        </ScrollView>
      </Animated.View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#090F1E',
  },
  header: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    backgroundColor: '#111B33',
    borderBottomWidth: 1,
    borderBottomColor: '#1E2D4D',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  brandLogoFrame: {
    width: 40,
    height: 40,
    borderRadius: 20,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#2DD4BF',
    backgroundColor: '#090F1E',
  },
  brandLogoImg: {
    width: '100%',
    height: '100%',
  },
  headerTitle: {
    color: '#F8FAFC',
    fontSize: 17,
    fontWeight: '800',
  },
  headerSub: {
    color: '#94A3B8',
    fontSize: 11.5,
    marginTop: 2,
  },
  homeBtn: {
    backgroundColor: '#1E2D4D',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#334873',
  },
  homeBtnActive: {
    backgroundColor: 'rgba(20, 184, 166, 0.2)',
    borderColor: '#2DD4BF',
  },
  homeBtnText: {
    color: '#E2E8F0',
    fontSize: 11.5,
    fontWeight: '700',
  },
  homeBtnTextActive: {
    color: '#5EEAD4',
    fontWeight: '800',
  },
  scrollBody: {
    padding: 16,
    paddingBottom: 40,
  },
  heroPanel: {
    backgroundColor: '#111B33',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: '#223458',
    marginBottom: 16,
  },
  heroEyebrow: {
    color: '#2DD4BF',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    marginBottom: 4,
  },
  heroHeading: {
    color: '#F8FAFC',
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 12,
  },
  searchBox: {
    flexDirection: 'row',
    gap: 8,
  },
  searchInput: {
    flex: 1,
    backgroundColor: '#090F1E',
    color: '#F8FAFC',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 14,
    borderWidth: 1,
    borderColor: '#24365C',
  },
  searchBtn: {
    backgroundColor: '#14B8A6',
    borderRadius: 12,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  searchBtnText: {
    color: '#06101E',
    fontWeight: '800',
    fontSize: 14,
  },
  quickChipRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 12,
    paddingRight: 4,
  },
  quickChip: {
    backgroundColor: '#090F1E',
    borderWidth: 1,
    borderColor: '#223458',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  quickChipActive: {
    backgroundColor: 'rgba(20, 184, 166, 0.18)',
    borderColor: '#2DD4BF',
  },
  quickChipText: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '700',
  },
  quickChipTextActive: {
    color: '#5EEAD4',
    fontWeight: '800',
  },
  rankingSection: {
    marginBottom: 16,
  },
  rankingLoadingBox: {
    backgroundColor: '#111B33',
    borderRadius: 14,
    paddingVertical: 20,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: '#1E2D4D',
  },
  rankingScroll: {
    gap: 10,
    paddingRight: 4,
  },
  rankCard: {
    width: 132,
    backgroundColor: '#111B33',
    borderRadius: 16,
    padding: 10,
    borderWidth: 1,
    borderColor: '#1E2D4D',
    gap: 6,
  },
  rankTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  rankBadge: {
    backgroundColor: '#1E2D4D',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  rankBadgeGold: {
    backgroundColor: 'rgba(250, 204, 21, 0.22)',
  },
  rankBadgeSilver: {
    backgroundColor: 'rgba(203, 213, 225, 0.22)',
  },
  rankBadgeBronze: {
    backgroundColor: 'rgba(251, 146, 60, 0.22)',
  },
  rankBadgeText: {
    color: '#F8FAFC',
    fontSize: 11,
    fontWeight: '800',
  },
  rankCardNum: {
    color: '#64748B',
    fontSize: 10,
    fontWeight: '700',
  },
  rankImg: {
    width: '100%',
    height: 112,
    borderRadius: 10,
    backgroundColor: '#090F1E',
  },
  rankTitle: {
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '800',
  },
  rankSub: {
    color: '#94A3B8',
    fontSize: 10.5,
  },
  listHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginBottom: 10,
    paddingHorizontal: 2,
  },
  listHeaderTitle: {
    color: '#E2E8F0',
    fontSize: 14,
    fontWeight: '800',
  },
  listHeaderCount: {
    color: '#64748B',
    fontSize: 12,
    fontWeight: '700',
  },
  errorBox: {
    backgroundColor: 'rgba(244, 63, 94, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(244, 63, 94, 0.45)',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  errorText: {
    color: '#FDA4AF',
    fontSize: 12,
  },
  centerBox: {
    paddingVertical: 44,
    alignItems: 'center',
    gap: 10,
  },
  mutedText: {
    color: '#8DA0BE',
    fontSize: 13,
    textAlign: 'center',
  },
  cardList: {
    gap: 10,
  },
  cardRow: {
    flexDirection: 'row',
    backgroundColor: '#111B33',
    borderRadius: 16,
    padding: 10,
    gap: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#1E2D4D',
  },
  thumbImg: {
    width: 58,
    height: 80,
    borderRadius: 10,
    backgroundColor: '#090F1E',
  },
  thumbPlaceholder: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  cardMeta: {
    flex: 1,
    gap: 4,
  },
  badgeRow: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
  },
  numBadge: {
    backgroundColor: 'rgba(20, 184, 166, 0.16)',
    color: '#5EEAD4',
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  jpBadge: {
    backgroundColor: '#1E2D4D',
    color: '#E2E8F0',
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  cardTitle: {
    color: '#F8FAFC',
    fontSize: 16,
    fontWeight: '700',
  },
  cardSub: {
    color: '#94A3B8',
    fontSize: 12,
  },
  chevronCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#090F1E',
    borderWidth: 1,
    borderColor: '#1E2D4D',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chevronText: {
    color: '#94A3B8',
    fontSize: 18,
    lineHeight: 20,
  },
  detailActionBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  backBtn: {
    backgroundColor: '#111B33',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#1E2D4D',
  },
  backBtnText: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '600',
  },
  backHomeInlineBtn: {
    backgroundColor: 'rgba(20, 184, 166, 0.14)',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(45, 212, 191, 0.35)',
  },
  backHomeInlineText: {
    color: '#5EEAD4',
    fontSize: 12,
    fontWeight: '800',
  },
  detailCard: {
    flexDirection: 'row',
    backgroundColor: '#111B33',
    borderRadius: 16,
    padding: 14,
    gap: 14,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#1E2D4D',
  },
  detailImg: {
    width: 82,
    height: 114,
    borderRadius: 10,
  },
  detailInfo: {
    flex: 1,
    gap: 5,
  },
  detailTitle: {
    color: '#F8FAFC',
    fontSize: 18,
    fontWeight: '800',
  },
  detailSub: {
    color: '#94A3B8',
    fontSize: 12,
  },
  metricStrip: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 6,
  },
  metricBox: {
    flex: 1,
    backgroundColor: '#090F1E',
    borderRadius: 10,
    padding: 8,
    borderWidth: 1,
    borderColor: '#1C2A48',
  },
  metricLabel: {
    color: '#94A3B8',
    fontSize: 10,
  },
  metricVal: {
    color: '#2DD4BF',
    fontSize: 13,
    fontWeight: '800',
    marginTop: 2,
  },
  sectionHeading: {
    color: '#E2E8F0',
    fontSize: 14,
    fontWeight: '800',
    marginBottom: 6,
  },
  gradeRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 16,
  },
  gradePill: {
    flex: 1,
    backgroundColor: '#111B33',
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#24365C',
    alignItems: 'center',
  },
  gradePillActive: {
    backgroundColor: '#14B8A6',
    borderColor: '#14B8A6',
  },
  gradeText: {
    color: '#CBD5E1',
    fontSize: 14,
    fontWeight: '700',
  },
  gradeTextActive: {
    color: '#06101E',
    fontWeight: '800',
  },
  chartSection: {
    backgroundColor: '#111B33',
    borderRadius: 16,
    padding: 14,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#1E2D4D',
  },
  chartTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  currSwitch: {
    flexDirection: 'row',
    backgroundColor: '#090F1E',
    borderRadius: 8,
    padding: 2,
    borderWidth: 1,
    borderColor: '#1E2D4D',
  },
  currBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
  },
  currBtnActive: {
    backgroundColor: '#14B8A6',
  },
  currText: {
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '700',
  },
  currTextActive: {
    color: '#06101E',
    fontWeight: '800',
  },
  rangeBar: {
    flexDirection: 'row',
    backgroundColor: '#090F1E',
    borderRadius: 10,
    padding: 3,
    marginTop: 10,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#1E2D4D',
  },
  rangeBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
  },
  rangeBtnActive: {
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#14B8A6',
  },
  rangeText: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '700',
  },
  rangeTextActive: {
    color: '#5EEAD4',
    fontWeight: '800',
  },
  chartFrame: {
    flexDirection: 'row',
    backgroundColor: '#090F1E',
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderWidth: 1,
    borderColor: '#192642',
    alignItems: 'stretch',
  },
  yPriceCol: {
    width: 54,
    justifyContent: 'space-between',
    paddingRight: 6,
    paddingTop: 10,
    paddingBottom: 26,
  },
  plotContainer: {
    flex: 1,
    minWidth: 0,
    position: 'relative',
  },
  floatingTooltip: {
    position: 'absolute',
    backgroundColor: 'rgba(15, 23, 42, 0.96)',
    borderWidth: 1,
    borderColor: '#2DD4BF',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 5,
    elevation: 5,
  },
  floatingDate: {
    color: '#CBD5E1',
    fontSize: 10,
    fontWeight: '700',
  },
  floatingPrice: {
    color: '#2DD4BF',
    fontSize: 12.5,
    fontWeight: '800',
    marginTop: 1,
  },
  scaleLabel: {
    color: '#64748B',
    fontSize: 9.5,
    fontWeight: '700',
  },
  recentThreeList: {
    gap: 10,
  },
  recentCard: {
    backgroundColor: '#111B33',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#1E2D4D',
    gap: 6,
  },
  recentTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  recentBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  recentGrade: {
    color: '#2DD4BF',
    fontSize: 12,
    fontWeight: '800',
  },
  timePill: {
    backgroundColor: 'rgba(45, 212, 191, 0.14)',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  timePillText: {
    color: '#5EEAD4',
    fontSize: 11,
    fontWeight: '700',
  },
  recentQty: {
    color: '#2DD4BF',
    fontSize: 12,
    fontWeight: '700',
  },
  recentPriceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
  },
  recentTwd: {
    color: '#F8FAFC',
    fontSize: 20,
    fontWeight: '800',
  },
  recentJpy: {
    color: '#94A3B8',
    fontSize: 13,
    fontWeight: '700',
  },
  recentMeta: {
    color: '#8DA0BE',
    fontSize: 12,
  },
});