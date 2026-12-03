/** Same-origin download links. They are navigations, so the browser streams the file. */
const segment = encodeURIComponent;

export function exportDownloadHref(datasetId: string, jobId: string, base = '/api'): string {
	return `${base}/datasets/${segment(datasetId)}/exports/${segment(jobId)}/download`;
}

export function snapshotArchiveHref(datasetId: string, snapshotId: string, base = '/api'): string {
	return `${base}/datasets/${segment(datasetId)}/snapshots/${segment(snapshotId)}/archive`;
}

export function snapshotManifestHref(datasetId: string, snapshotId: string, base = '/api'): string {
	return `${base}/datasets/${segment(datasetId)}/snapshots/${segment(snapshotId)}/manifest`;
}
