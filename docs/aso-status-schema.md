# ASO status file: data/status.json (written by `aso status --out`, read by the conductor dashboard)

One JSON object. Every field may be null/empty when its source is missing; consumers must not crash on
missing keys. Dates are ISO 8601 UTC strings. Schema version lets the dashboard refuse a newer major.

```json
{
  "schema": 1,
  "generated_at": "2026-12-07T06:00:12+00:00",
  "aso_root": "/Users/furkan/Documents/projects/aso-analytics",
  "daily": {"last_run_at": "...", "ok": true, "errors": ["park: snapshot failed: ..."]},
  "apps": [
    {
      "key": "park",
      "name": "Car Parking 3D: Park Ustası",
      "kind": "game",
      "project_path": "/Users/furkan/Documents/projects/park-oyunu",   // absolute, from apps.yaml `project`, or null
      "snapshot_at": "2026-12-06T21:51:14+00:00",
      "stale": false,                                                   // snapshot older than 36 h
      "ios": {
        "app_id": "6841127858",
        "store_url": "https://apps.apple.com/app/id6841127858",
        "version": "1.0.5",                    // version the snapshot read (editable one if any)
        "version_state": "WAITING_FOR_REVIEW",
        "locales": ["de-DE", "en-GB", "..."],
        "ratings": {"us": {"rating": 4.8, "count": 3}, "tr": {"rating": null, "count": 0}}
      },
      "play": {
        "package": "com.verdainteractive.carparking3d",
        "store_url": "https://play.google.com/store/apps/details?id=com.verdainteractive.carparking3d",
        "live_in_production": false,
        "locales": ["de-DE", "..."],
        "tracks": {"alpha": [{"version_codes": ["18"], "status": "completed"}]},
        "ratings": {"us": {"rating": null, "count": 0}}
      },
      "analytics": {                            // App Store Analytics (aso.ios_analytics.summarize)
        "available": false,
        "reason": "no report rows yet: ...",
        "first_day": null, "last_day": null,
        "last_28d": {"impressions": 0, "page_views": 0, "first_downloads": 0, "page_view_rate": 0.0,
                      "conversion_from_impression": 0.0},
        "prev_28d": {},
        "weekly": [{"week": "2026-11-30", "impressions": 0, "page_views": 0, "first_downloads": 0}]
      },
      "findings": {
        "counts": {"high": 3, "medium": 5, "low": 2},
        "top": [{"id": "I16", "severity": "high", "store": "ios", "locale": null, "message": "...", "fix": "..."}]  // at most 8, high first
      },
      "ranks": [
        {
          "country": "us", "device": "iphone", "term": "car parking",
          "points": [{"at": "2026-12-06T20:41:32+00:00", "rank": null}],   // rank 1-based, null = not in top 200; oldest first, at most 60
          "latest": null, "previous": null, "best": null
        }
      ],
      "markers": [{"date": "...", "kind": "change", "text": "..."}],      // newest first, at most 30
      "changes": [                                                       // newest first, at most 30
        {"at": "...", "proposal": "proposals/park/park-play.yaml", "stores": ["play"], "locales": ["de-DE"],
         "fields": ["title", "shortDescription"], "count": 27}
      ],
      "warnings": ["App Store Analytics: no report rows yet"]
    }
  ]
}
```
