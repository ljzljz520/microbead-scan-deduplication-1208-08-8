import { PerformanceIndex } from './performance-store.mjs';
import { round } from './domain.mjs';

const index = new PerformanceIndex({ beadCount: 120, passCount: 25, pointsPerBeadPass: 1000 });
const switchMetrics = index.benchmarkSwitches(500);
const checkMetrics = index.checkAll();

console.log('微珠扫描对照盘 · 性能基准');
console.log('='.repeat(64));
console.log(`数据规模: ${index.totalPoints.toLocaleString()} 观测点（${index.beadCount}珠 × ${index.passCount}遍 × ${index.pointsPerBeadPass}点）`);
console.log(`列式索引构建: ${index.generationMs} ms；堆内存: ${round(process.memoryUsage().heapUsed / 1024 / 1024, 1)} MB`);
console.log(`珠号切换分布: P50=${switchMetrics.p50Ms}ms P95=${switchMetrics.p95Ms}ms P99=${switchMetrics.p99Ms}ms max=${switchMetrics.maxMs}ms`);
console.log(`观测点核对: ${checkMetrics.checked.toLocaleString()}点 / ${checkMetrics.elapsedMs}ms = ${checkMetrics.throughputPerSecond.toLocaleString()} points/s`);
console.log(`门槛: 切换P95 < 65ms => ${switchMetrics.p95Ms < 65 ? 'PASS' : 'FAIL'}`);
console.log(`门槛: 双核核对 >= 80,000 points/s => ${checkMetrics.throughputPerSecond >= 80000 ? 'PASS' : 'FAIL'}`);

if (switchMetrics.p95Ms >= 65 || checkMetrics.throughputPerSecond < 80000) process.exit(1);
