package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"

	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/deepdemos/ds-demos-showcase/backend/internal/api"
)

// 第三方基准目录与单榜详情（模型域 §5.3 的读取侧）。
//
// # 为什么不给「综合分」
//
// 不同榜单的口径、参赛数、是否自报都不同，归一化方案在模型域里还是待定项。
// 这一层只把「每张榜给了什么」如实摆出来；算一个总分出来，读者会以为它可比。
//
// # 为什么没有版本时仍然 200
//
// 「这个基准存在，但还没有录入版本」是正常状态，不是 404。给它 404 会让
// 「刚建了词条、还没导数据」看起来像链接坏了。

func (h *Handler) ListBenchmarks(w http.ResponseWriter, r *http.Request) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	rows, err := h.queries.ListBenchmarks(ctx)
	if err != nil {
		unavailable(w, err)
		return
	}

	items := make([]api.BenchmarkSummary, 0, len(rows))
	for _, row := range rows {
		items = append(items, api.BenchmarkSummary{
			Slug:          row.Slug,
			Name:          row.Name,
			Publisher:     row.Publisher,
			Category:      row.Category,
			Description:   row.Description,
			VersionCount:  int(row.VersionCount),
			ModelCount:    int(row.ModelCount),
			LatestVersion: row.LatestVersion,
		})
	}

	writeJSON(w, http.StatusOK, api.BenchmarkList{Items: items})
}

func (h *Handler) GetBenchmark(w http.ResponseWriter, r *http.Request, slug string) {
	if h.queries == nil {
		unavailable(w, errors.New("database not configured"))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()

	bench, err := h.queries.GetBenchmarkBySlug(ctx, slug)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, api.NotFound, "没有这个基准")
			return
		}
		unavailable(w, err)
		return
	}

	detail := api.BenchmarkDetail{
		Slug:        bench.Slug,
		Name:        bench.Name,
		Publisher:   bench.Publisher,
		Category:    bench.Category,
		Description: bench.Description,
		HomepageUrl: bench.HomepageUrl,
		Metrics:     []api.BenchmarkMetric{},
		Scores:      []api.BenchmarkScore{},
	}

	version, err := h.queries.GetLatestBenchmarkVersion(ctx, bench.ID)
	if err == nil {
		detail.Version = &version.Version
		asOf := openapi_types.Date{Time: version.AsOf.Time}
		detail.AsOf = &asOf
		if version.ParticipantCount.Valid {
			participants := int(version.ParticipantCount.Int64)
			detail.ParticipantCount = &participants
		}
		if version.SourceUrl != "" {
			source := version.SourceUrl
			detail.SourceUrl = &source
		}

		metrics, err := h.queries.ListBenchmarkMetrics(ctx, version.ID)
		if err != nil {
			unavailable(w, err)
			return
		}
		for _, metric := range metrics {
			detail.Metrics = append(detail.Metrics, api.BenchmarkMetric{
				Key:            metric.Key,
				Label:          metric.Label,
				Unit:           metric.Unit,
				HigherIsBetter: metric.HigherIsBetter,
				IsPrimary:      metric.IsPrimary,
			})
		}

		scores, err := h.queries.ListBenchmarkScores(ctx, version.ID)
		if err != nil {
			unavailable(w, err)
			return
		}
		for _, score := range scores {
			entry := api.BenchmarkScore{
				Score:        score.RawScore,
				ModelSlug:    score.ModelSlug,
				ModelName:    score.ModelName,
				ExternalName: score.ExternalName,
			}
			if score.Rank.Valid {
				rank := int(score.Rank.Int32)
				entry.Rank = &rank
			}
			detail.Scores = append(detail.Scores, entry)
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		unavailable(w, err)
		return
	}

	writeJSON(w, http.StatusOK, detail)
}
