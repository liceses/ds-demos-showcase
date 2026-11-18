package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 第三方基准目录与单榜详情。

func resetBenchmarks(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	for _, sql := range []string{
		"DELETE FROM benchmark_scores WHERE external_name LIKE 'it-bench%'",
		"DELETE FROM benchmark_metrics WHERE version_id IN (SELECT id FROM benchmark_versions WHERE version LIKE 'it%')",
		"DELETE FROM benchmark_versions WHERE version LIKE 'it%'",
		"DELETE FROM benchmarks WHERE slug LIKE 'it-bench%'",
		"DELETE FROM models WHERE slug LIKE 'it-bench%'",
	} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatalf("清理基准夹具失败（%s）: %v", sql, err)
		}
	}
}

func mkBenchmark(t *testing.T, pool *pgxpool.Pool, slug string, withVersion bool) int64 {
	t.Helper()
	ctx := context.Background()
	var benchmarkID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO benchmarks (slug, name, publisher, category, description) VALUES ($1, $2, '测试出版社', 'coding', '一句说明') RETURNING id",
		slug, "基准 "+slug).Scan(&benchmarkID); err != nil {
		t.Fatalf("建基准失败: %v", err)
	}
	if !withVersion {
		return benchmarkID
	}
	var versionID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO benchmark_versions (benchmark_id, version, as_of, participant_count) VALUES ($1, 'it-2026-11', current_date, 3) RETURNING id",
		benchmarkID).Scan(&versionID); err != nil {
		t.Fatalf("建版本失败: %v", err)
	}
	var metricID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO benchmark_metrics (version_id, key, label, unit, is_primary) VALUES ($1, 'acc', '准确率', '%', true) RETURNING id",
		versionID).Scan(&metricID); err != nil {
		t.Fatalf("建指标失败: %v", err)
	}
	var modelID int64
	if err := pool.QueryRow(ctx,
		"INSERT INTO models (slug, name, vendor, status) VALUES ($1, $2, '测试厂商', 'active') RETURNING id",
		"it-bench-model", "基准测试模型").Scan(&modelID); err != nil {
		t.Fatalf("建模型失败: %v", err)
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO benchmark_scores (metric_id, model_id, external_name, external_name_key, match_status, raw_score, rank) VALUES ($1, $2, $3, $4, 'matched', 88.5, 1)",
		metricID, modelID, "基准测试模型", "it-bench-model"); err != nil {
		t.Fatalf("建分数失败: %v", err)
	}
	return benchmarkID
}

func TestIntegrationBenchmarksListAndDetail(t *testing.T) {
	h, _, pool := newSortHandler(t)
	resetBenchmarks(t, pool)
	mkBenchmark(t, pool, "it-bench-mmlu", true)
	mkBenchmark(t, pool, "it-bench-empty", false)

	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/benchmarks", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("列表应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var list api.BenchmarkList
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatalf("解析列表失败: %v", err)
	}
	bySlug := map[string]api.BenchmarkSummary{}
	for _, item := range list.Items {
		bySlug[item.Slug] = item
	}
	withVersion, ok := bySlug["it-bench-mmlu"]
	if !ok {
		t.Fatalf("目录里缺 it-bench-mmlu: %+v", list.Items)
	}
	if withVersion.VersionCount != 1 || withVersion.ModelCount != 1 || withVersion.LatestVersion != "it-2026-11" {
		t.Fatalf("计数/版本号不对: %+v", withVersion)
	}
	if empty, ok := bySlug["it-bench-empty"]; !ok || empty.VersionCount != 0 || empty.LatestVersion != "" {
		t.Fatalf("没有版本的基准也应出现且计数为 0: %+v", empty)
	}

	rec = httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/benchmarks/it-bench-mmlu", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("详情应 200，got %d: %s", rec.Code, rec.Body.String())
	}
	var detail api.BenchmarkDetail
	if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
		t.Fatalf("解析详情失败: %v", err)
	}
	if detail.Version == nil || *detail.Version != "it-2026-11" {
		t.Fatalf("版本不对: %+v", detail.Version)
	}
	if len(detail.Metrics) != 1 || !detail.Metrics[0].IsPrimary || detail.Metrics[0].Key != "acc" {
		t.Fatalf("指标不对: %+v", detail.Metrics)
	}
	if len(detail.Scores) != 1 {
		t.Fatalf("名次表应有 1 行: %+v", detail.Scores)
	}
	score := detail.Scores[0]
	if score.ModelSlug != "it-bench-model" || score.Rank == nil || *score.Rank != 1 || score.Score != 88.5 {
		t.Fatalf("名次行不对: %+v", score)
	}

	// 没有版本的基准：200，但版本为 null、列表为空，而不是 404。
	rec = httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/benchmarks/it-bench-empty", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("无版本基准也应 200，got %d", rec.Code)
	}
	var emptyDetail api.BenchmarkDetail
	if err := json.Unmarshal(rec.Body.Bytes(), &emptyDetail); err != nil {
		t.Fatalf("解析空详情失败: %v", err)
	}
	if emptyDetail.Version != nil || len(emptyDetail.Metrics) != 0 || len(emptyDetail.Scores) != 0 {
		t.Fatalf("无版本基准不该有版本/指标/名次: %+v", emptyDetail)
	}
}

func TestIntegrationBenchmarkNotFound(t *testing.T) {
	h, _, _ := newSortHandler(t)

	rec := httptest.NewRecorder()
	NewRouter(h, nil, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/benchmarks/nope-nope", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("未知基准应 404，got %d", rec.Code)
	}
}
