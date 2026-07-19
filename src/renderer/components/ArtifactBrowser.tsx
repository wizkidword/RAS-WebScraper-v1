import type { Dispatch, SetStateAction } from "react";
import type { ScrapedAssetRecord, ScrapedPageRecord, StoredRun } from "../../shared/types";
import { assetArtifactId, createRunArtifactUrl, pageArtifactId } from "../../shared/run-artifacts";
import {
  assetArtifactFilterOptions,
  assetDisplayModeOptions,
  formatAssetTypeLabel,
  formatFileSize,
  hasAssetExtras,
  pageArtifactFilterOptions,
  type ArtifactPreview,
  type ArtifactSelection,
  type AssetArtifactFilter,
  type AssetDisplayMode,
  type PageArtifactFilter
} from "../app-shell-support";

interface ArtifactBrowserProps {
  artifactQuery: string;
  setArtifactQuery: Dispatch<SetStateAction<string>>;
  selectedRun: StoredRun | null;
  selectedRunPages: ScrapedPageRecord[];
  selectedRunAssets: ScrapedAssetRecord[];
  pageArtifactCounts: Record<PageArtifactFilter, number>;
  assetArtifactCounts: Record<AssetArtifactFilter, number>;
  pageArtifactFilter: PageArtifactFilter;
  setPageArtifactFilter: Dispatch<SetStateAction<PageArtifactFilter>>;
  assetArtifactFilter: AssetArtifactFilter;
  setAssetArtifactFilter: Dispatch<SetStateAction<AssetArtifactFilter>>;
  assetDisplayMode: AssetDisplayMode;
  setAssetDisplayMode: Dispatch<SetStateAction<AssetDisplayMode>>;
  filteredVisualAssetCount: number;
  filteredRunPages: ScrapedPageRecord[];
  filteredRunAssets: ScrapedAssetRecord[];
  selectedArtifact: ArtifactSelection;
  setSelectedArtifact: Dispatch<SetStateAction<ArtifactSelection>>;
  selectedPageArtifact: ScrapedPageRecord | null;
  selectedAssetArtifact: ScrapedAssetRecord | null;
  isArtifactPreviewLoading: boolean;
  artifactPreview: ArtifactPreview | null;
  isRunManifestLoading: boolean;
  openRunArtifact: (artifactId: string, successMessage: string, failureMessage: string) => Promise<void>;
}

interface ArtifactActionButtonsProps {
  asset: ScrapedAssetRecord;
  setSelectedArtifact: Dispatch<SetStateAction<ArtifactSelection>>;
  openRunArtifact: ArtifactBrowserProps["openRunArtifact"];
}

function ArtifactActionButtons({ asset, setSelectedArtifact, openRunArtifact }: ArtifactActionButtonsProps) {
  const enrichment = asset.enrichment;
  const thumbnailPath = enrichment?.thumbnailPaths?.[0];

  return (
    <div className="artifact-actions">
      <button
        type="button"
        className="mini-button"
        onClick={() => setSelectedArtifact({ kind: "asset", id: asset.id })}
      >
        Preview
      </button>
      {asset.filePath ? (
        <button
          type="button"
          className="mini-button"
          onClick={() =>
            void openRunArtifact(
              assetArtifactId(asset.id, "file"),
              `Opened saved file for ${asset.url}.`,
              `Unable to open saved file for ${asset.url}.`
            )
          }
        >
          File
        </button>
      ) : null}
      {enrichment?.transcriptPath ? (
        <button
          type="button"
          className="mini-button"
          onClick={() =>
            void openRunArtifact(
              assetArtifactId(asset.id, "transcript"),
              `Opened transcript for ${asset.url}.`,
              `Unable to open transcript for ${asset.url}.`
            )
          }
        >
          Transcript
        </button>
      ) : null}
      {enrichment?.ocrPath ? (
        <button
          type="button"
          className="mini-button"
          onClick={() =>
            void openRunArtifact(
              assetArtifactId(asset.id, "ocr"),
              `Opened OCR text for ${asset.url}.`,
              `Unable to open OCR text for ${asset.url}.`
            )
          }
        >
          OCR
        </button>
      ) : null}
      {enrichment?.tagsPath ? (
        <button
          type="button"
          className="mini-button"
          onClick={() =>
            void openRunArtifact(
              assetArtifactId(asset.id, "tags"),
              `Opened tags for ${asset.url}.`,
              `Unable to open tags for ${asset.url}.`
            )
          }
        >
          Tags
        </button>
      ) : null}
      {thumbnailPath ? (
        <button
          type="button"
          className="mini-button"
          onClick={() =>
            void openRunArtifact(
              assetArtifactId(asset.id, "thumbnail", 0),
              `Opened thumbnail for ${asset.url}.`,
              `Unable to open thumbnail for ${asset.url}.`
            )
          }
        >
          Thumbnail
        </button>
      ) : null}
    </div>
  );
}

function getAssetVisualArtifactId(asset: ScrapedAssetRecord) {
  if (asset.type === "images" && asset.filePath) {
    return assetArtifactId(asset.id, "file");
  }
  return asset.enrichment?.thumbnailPaths?.[0] ? assetArtifactId(asset.id, "thumbnail", 0) : undefined;
}

export function ArtifactBrowser({
  artifactQuery,
  setArtifactQuery,
  selectedRun,
  selectedRunPages,
  selectedRunAssets,
  pageArtifactCounts,
  assetArtifactCounts,
  pageArtifactFilter,
  setPageArtifactFilter,
  assetArtifactFilter,
  setAssetArtifactFilter,
  assetDisplayMode,
  setAssetDisplayMode,
  filteredVisualAssetCount,
  filteredRunPages,
  filteredRunAssets,
  selectedArtifact,
  setSelectedArtifact,
  selectedPageArtifact,
  selectedAssetArtifact,
  isArtifactPreviewLoading,
  artifactPreview,
  isRunManifestLoading,
  openRunArtifact
}: ArtifactBrowserProps) {
  const previewUrl =
    selectedRun && artifactPreview?.visualArtifactId
      ? createRunArtifactUrl(selectedRun.id, artifactPreview.visualArtifactId)
      : undefined;

  return (
    <section className="artifact-browser-grid">
      <section className="section-block artifact-toolbar-panel">
        <div className="artifact-toolbar-grid">
          <label className="artifact-search-field">
            <span>Search saved files</span>
            <input
              type="text"
              value={artifactQuery}
              onChange={(event) => setArtifactQuery(event.target.value)}
              placeholder="Filter by title, URL, source page, mime type, or notes"
            />
          </label>

          <div className="artifact-toolbar-summary">
            <span className="field-label">This run</span>
            <div className="artifact-summary-strip">
              <span>
                Pages <strong>{selectedRunPages.length}</strong>
              </span>
              <span>
                Assets <strong>{selectedRunAssets.length}</strong>
              </span>
              <span>
                Images <strong>{assetArtifactCounts.images}</strong>
              </span>
              <span>
                Video <strong>{assetArtifactCounts.video}</strong>
              </span>
            </div>
          </div>
        </div>

        <div className="artifact-toolbar-groups">
          <div className="artifact-toolbar-group">
            <span className="field-label">Page focus</span>
            <div className="artifact-chip-row">
              {pageArtifactFilterOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={pageArtifactFilter === option.value ? "toggle-chip active" : "toggle-chip"}
                  onClick={() => setPageArtifactFilter(option.value)}
                >
                  {option.label} ({pageArtifactCounts[option.value]})
                </button>
              ))}
            </div>
          </div>

          <div className="artifact-toolbar-group">
            <span className="field-label">Asset focus</span>
            <div className="artifact-chip-row">
              {assetArtifactFilterOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={assetArtifactFilter === option.value ? "toggle-chip active" : "toggle-chip"}
                  onClick={() => setAssetArtifactFilter(option.value)}
                >
                  {option.label} ({assetArtifactCounts[option.value]})
                </button>
              ))}
            </div>
          </div>

          <div className="artifact-toolbar-group">
            <span className="field-label">Asset view</span>
            <div className="artifact-chip-row">
              {assetDisplayModeOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={assetDisplayMode === option.value ? "toggle-chip active" : "toggle-chip"}
                  onClick={() => setAssetDisplayMode(option.value)}
                >
                  {option.label}
                </button>
              ))}
              <span className="artifact-inline-note">
                {assetDisplayMode === "gallery"
                  ? `${filteredVisualAssetCount} of ${filteredRunAssets.length} shown with thumbnails or saved images.`
                  : `${filteredRunAssets.length} assets in the current view.`}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="section-block artifact-preview-panel">
        <div className="section-heading">
          <h2>Artifact preview</h2>
          <span>
            {!selectedArtifact
              ? "None selected"
              : selectedArtifact.kind === "page"
                ? selectedPageArtifact?.title ?? "Page artifact"
                : selectedAssetArtifact
                  ? `${formatAssetTypeLabel(selectedAssetArtifact.type)} artifact`
                  : "Asset artifact"}
          </span>
        </div>

        {!selectedArtifact ? (
          <p className="empty-copy">
            Choose a page or asset below to preview screenshots, thumbnails, summaries, transcripts, OCR, and tags
            inline.
          </p>
        ) : isArtifactPreviewLoading ? (
          <p className="empty-copy">Loading artifact preview...</p>
        ) : artifactPreview ? (
          <div className="artifact-preview-layout">
            {previewUrl ? (
              <img
                className="artifact-preview-image"
                src={previewUrl}
                alt="Selected artifact preview"
              />
            ) : (
              <div className="artifact-preview-placeholder">No image preview for this artifact yet.</div>
            )}
            <div className="artifact-preview-copy">
              <div className="snippet-block">
                <span>{artifactPreview.primaryLabel}</span>
                <strong>{artifactPreview.title}</strong>
                <pre>{artifactPreview.primaryText}</pre>
              </div>
              {artifactPreview.secondaryText ? (
                <div className="snippet-block">
                  <span>{artifactPreview.secondaryLabel}</span>
                  <pre>{artifactPreview.secondaryText}</pre>
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <p className="empty-copy">No inline preview is available for this artifact yet.</p>
        )}
      </section>

      <div className="feed-column">
        <div className="section-heading">
          <h2>Run pages</h2>
          <span>
            {filteredRunPages.length}
            {filteredRunPages.length !== selectedRunPages.length ? ` / ${selectedRunPages.length}` : ""}
          </span>
        </div>
        <div className="feed-list">
          {!selectedRun ? (
            <p className="empty-copy">
              Choose a run to browse its saved page text, metadata, screenshots, and summaries here.
            </p>
          ) : isRunManifestLoading && selectedRunPages.length === 0 ? (
            <p className="empty-copy">Loading saved page artifacts...</p>
          ) : selectedRunPages.length === 0 ? (
            <p className="empty-copy">No page artifacts are available for this run yet.</p>
          ) : filteredRunPages.length === 0 ? (
            <p className="empty-copy">No page artifacts match the current search and page filters.</p>
          ) : (
            filteredRunPages.map((page) => (
              <article
                key={page.id}
                className={selectedArtifact?.kind === "page" && selectedArtifact.id === page.id ? "feed-item artifact-item-selected" : "feed-item"}
              >
                <div>
                  <strong>{page.title}</strong>
                  <p>{page.url}</p>
                </div>
                <div className="feed-meta">
                  <span>{page.textLength.toLocaleString()} characters</span>
                  <span>{page.counts.images} images found</span>
                  <span>{page.summaryFilePath ? "summary saved" : "summary off"}</span>
                </div>
                <div className="artifact-actions">
                  <button
                    type="button"
                    className="mini-button"
                    onClick={() => setSelectedArtifact({ kind: "page", id: page.id })}
                  >
                    Preview
                  </button>
                  <button
                    type="button"
                    className="mini-button"
                    onClick={() =>
                      void openRunArtifact(
                        pageArtifactId(page.id, "text"),
                        `Opened page text for ${page.title}.`,
                        `Unable to open page text for ${page.title}.`
                      )
                    }
                  >
                    Text
                  </button>
                  <button
                    type="button"
                    className="mini-button"
                    onClick={() =>
                      void openRunArtifact(
                        pageArtifactId(page.id, "metadata"),
                        `Opened metadata for ${page.title}.`,
                        `Unable to open metadata for ${page.title}.`
                      )
                    }
                  >
                    Metadata
                  </button>
                  {page.screenshotPath ? (
                    <button
                      type="button"
                      className="mini-button"
                      onClick={() =>
                        void openRunArtifact(
                          pageArtifactId(page.id, "screenshot"),
                          `Opened screenshot for ${page.title}.`,
                          `Unable to open screenshot for ${page.title}.`
                        )
                      }
                    >
                      Screenshot
                    </button>
                  ) : null}
                  {page.summaryFilePath ? (
                    <button
                      type="button"
                      className="mini-button"
                      onClick={() =>
                        void openRunArtifact(
                          pageArtifactId(page.id, "summary"),
                          `Opened summary for ${page.title}.`,
                          `Unable to open summary for ${page.title}.`
                        )
                      }
                    >
                      Summary
                    </button>
                  ) : null}
                </div>
              </article>
            ))
          )}
        </div>
      </div>

      <div className="feed-column">
        <div className="section-heading">
          <h2>Run assets</h2>
          <span>
            {filteredRunAssets.length}
            {filteredRunAssets.length !== selectedRunAssets.length ? ` / ${selectedRunAssets.length}` : ""}
          </span>
        </div>
        {!selectedRun ? (
          <p className="empty-copy">Choose a run to browse saved files, transcripts, OCR output, tags, and thumbnails.</p>
        ) : isRunManifestLoading && selectedRunAssets.length === 0 ? (
          <p className="empty-copy">Loading saved asset artifacts...</p>
        ) : selectedRunAssets.length === 0 ? (
          <p className="empty-copy">No saved assets are available for this run yet.</p>
        ) : filteredRunAssets.length === 0 ? (
          <p className="empty-copy">No assets match the current search and asset filters.</p>
        ) : assetDisplayMode === "gallery" ? (
          <div className="artifact-gallery">
            {filteredRunAssets.map((asset) => {
              const visualArtifactId = getAssetVisualArtifactId(asset);
              const visualUrl = visualArtifactId ? createRunArtifactUrl(selectedRun.id, visualArtifactId) : undefined;
              return (
                <article
                  key={asset.id}
                  className={
                    selectedArtifact?.kind === "asset" && selectedArtifact.id === asset.id
                      ? "gallery-item artifact-item-selected"
                      : "gallery-item"
                  }
                >
                  {visualUrl ? (
                    <img
                      className="gallery-thumb"
                      src={visualUrl}
                      alt={`${formatAssetTypeLabel(asset.type)} preview`}
                    />
                  ) : (
                    <div className="gallery-thumb gallery-thumb-placeholder">No visual preview yet.</div>
                  )}
                  <div className="gallery-item-copy">
                    <strong>{formatAssetTypeLabel(asset.type)}</strong>
                    <p>{asset.url}</p>
                    <div className="feed-meta">
                      <span>{asset.status === "saved" ? "saved" : asset.status}</span>
                      <span>{hasAssetExtras(asset) ? "extras ready" : "no extras"}</span>
                      <span>{formatFileSize(asset.sizeBytes)}</span>
                    </div>
                    <ArtifactActionButtons
                      asset={asset}
                      setSelectedArtifact={setSelectedArtifact}
                      openRunArtifact={openRunArtifact}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="feed-list">
            {filteredRunAssets.map((asset) => (
              <article
                key={asset.id}
                className={selectedArtifact?.kind === "asset" && selectedArtifact.id === asset.id ? "feed-item artifact-item-selected" : "feed-item"}
              >
                <div>
                  <strong>{formatAssetTypeLabel(asset.type)}</strong>
                  <p>{asset.url}</p>
                </div>
                <div className="feed-meta">
                  <span>{asset.status === "saved" ? "saved" : asset.status}</span>
                  <span>{hasAssetExtras(asset) ? "extras ready" : "no extras"}</span>
                  <span>{formatFileSize(asset.sizeBytes)}</span>
                </div>
                <ArtifactActionButtons
                  asset={asset}
                  setSelectedArtifact={setSelectedArtifact}
                  openRunArtifact={openRunArtifact}
                />
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
