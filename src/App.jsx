import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const CONFIG = {
  title: "Surendra and Rukmini",
  subtitle: "Engagement",
  folderId: import.meta.env.VITE_DRIVE_FOLDER_ID || "",
  apiKey: import.meta.env.VITE_GOOGLE_API_KEY || "",
  refreshSeconds: 60,
  batchSize: 30,
  loadNextAfter: 20,
  newestFirst: true,
};

const PREVIEW_WIDTH = 360;
const CACHE_KEY = "engagement_photos_cache_v1";

const thumb = (id, w) => `https://lh3.googleusercontent.com/d/${id}=w${w}`;
const thumbFallback = (id, w) => `https://drive.google.com/thumbnail?id=${id}&sz=w${w}`;
const fullResUrl = (id) => `https://lh3.googleusercontent.com/d/${id}=s0`;

// Background queue to cache full-quality images after fast previews load
const MAX_FULL_CONCURRENT = 1;
const preloadedFullIds = new Set();
const fullQueue = [];
let activeFullDownloads = 0;

function pumpFullQueue() {
  while (activeFullDownloads < MAX_FULL_CONCURRENT && fullQueue.length > 0) {
    const id = fullQueue.shift();
    activeFullDownloads++;
    const img = new Image();
    const finish = () => {
      setTimeout(() => {
        activeFullDownloads--;
        pumpFullQueue();
      }, 300);
    };
    img.onload = finish;
    img.onerror = () => {
      const fb = new Image();
      fb.onload = finish;
      fb.onerror = finish;
      fb.src = thumbFallback(id, 2400);
    };
    img.src = fullResUrl(id);
  }
}

function queueFullResPreload(id) {
  if (!id || preloadedFullIds.has(id)) return;
  preloadedFullIds.add(id);
  fullQueue.push(id);
  pumpFullQueue();
}

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.photos)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(folderId, photos) {
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ folderId, photos, savedAt: Date.now() })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function columnsFor(width) {
  if (width < 520) return 2;
  if (width < 900) return 3;
  if (width < 1250) return 4;
  return 5;
}

function mapFiles(files) {
  return (files || []).map((f) => {
    const m = f.imageMediaMetadata || {};
    let w = m.width || 3;
    let h = m.height || 4;
    if (m.rotation === 1 || m.rotation === 3) {
      [w, h] = [h, w];
    }
    return { id: f.id, w, h, t: Date.parse(f.createdTime) || 0 };
  });
}

async function fetchPhotosFromDrive(folderId, apiKey) {
  // Prefer serverless proxy (/api/photos) when deployed without client-exposed keys
  if (!folderId || !apiKey) {
    const r = await fetch("/api/photos");
    if (r.ok) {
      const data = await r.json();
      return { folderId: data.folderId || folderId, photos: mapFiles(data.files) };
    }
    if (!folderId || !apiKey) {
      const errBody = await r.json().catch(() => ({}));
      throw new Error(
        errBody.error ||
          "Missing VITE_DRIVE_FOLDER_ID or VITE_GOOGLE_API_KEY in .env (or /api/photos env vars)."
      );
    }
  }

  const out = [];
  let token = "";
  do {
    const q = encodeURIComponent(
      `'${folderId}' in parents and mimeType contains 'image/' and trashed=false`
    );
    const fields = encodeURIComponent(
      "nextPageToken,files(id,name,createdTime,imageMediaMetadata(width,height,rotation))"
    );
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=200&orderBy=createdTime${
      CONFIG.newestFirst ? "%20desc" : ""
    }&key=${apiKey}${token ? `&pageToken=${token}` : ""}`;
    const r = await fetch(url);
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      throw new Error((e.error && e.error.message) || `Request failed (${r.status})`);
    }
    const j = await r.json();
    out.push(...(j.files || []));
    token = j.nextPageToken || "";
  } while (token);

  return { folderId, photos: mapFiles(out) };
}

function PhotoTile({ photo, index, total, onOpen, isTrigger, onTrigger }) {
  const [loaded, setLoaded] = useState(false);
  const [src, setSrc] = useState(() => thumb(photo.id, PREVIEW_WIDTH));
  const retryRef = useRef(0);
  const tileRef = useRef(null);
  const imgRef = useRef(null);

  useEffect(() => {
    retryRef.current = 0;
    setLoaded(false);
    setSrc(thumb(photo.id, PREVIEW_WIDTH));
  }, [photo.id]);

  useEffect(() => {
    if (imgRef.current?.complete && imgRef.current?.naturalWidth > 0) {
      setLoaded(true);
      queueFullResPreload(photo.id);
    }
  }, [src, photo.id]);

  useEffect(() => {
    if (!isTrigger || !tileRef.current) return;
    const el = tileRef.current;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        onTrigger();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isTrigger, onTrigger]);

  return (
    <div className="pw" ref={tileRef}>
      <button
        className="pin"
        style={{ aspectRatio: `${photo.w} / ${photo.h}` }}
        aria-label={`Open photo ${index + 1} of ${total}`}
        onClick={() => onOpen(index)}
      >
        <img
          ref={imgRef}
          src={src}
          loading="lazy"
          decoding="async"
          alt=""
          className={loaded ? "ok" : ""}
          onLoad={() => {
            setLoaded(true);
            queueFullResPreload(photo.id);
          }}
          onError={() => {
            const attempt = ++retryRef.current;
            if (attempt === 1) {
              setSrc(thumbFallback(photo.id, PREVIEW_WIDTH));
            } else if (attempt <= 3) {
              setTimeout(() => {
                setSrc(`${thumb(photo.id, PREVIEW_WIDTH)}&r=${attempt}`);
              }, attempt * 1500);
            }
          }}
        />
      </button>
      <a
        className="pdl"
        href={`https://drive.google.com/uc?export=download&id=${photo.id}`}
        download=""
        aria-label={`Download photo ${index + 1}`}
      >
        &#8681;
      </a>
    </div>
  );
}

export default function App() {
  const initialCache = useMemo(() => readCache(), []);
  const [allPhotos, setAllPhotos] = useState(() => initialCache?.photos || []);
  const [activeFolderId, setActiveFolderId] = useState(
    () => initialCache?.folderId || CONFIG.folderId
  );
  const [mode, setMode] = useState(CONFIG.newestFirst ? "new" : "old");
  const [colCount, setColCount] = useState(() => columnsFor(window.innerWidth));
  const [shown, setShown] = useState(CONFIG.batchSize);
  const [statusMsg, setStatusMsg] = useState(null);
  const [lbIndex, setLbIndex] = useState(null);
  const [lbSrc, setLbSrc] = useState("");

  const loadingRef = useRef(false);
  const knownRef = useRef(new Set((initialCache?.photos || []).map((p) => p.id)));
  const lastFetchedRef = useRef(initialCache?.savedAt || 0);
  const lbReqRef = useRef(0);
  const closeBtnRef = useRef(null);
  const touchStartXRef = useRef(0);

  const titleParts = useMemo(
    () => CONFIG.title.split(/\s+(?:and|&)\s+/i),
    []
  );

  useEffect(() => {
    document.title = CONFIG.title;
  }, []);

  const photos = useMemo(() => {
    return allPhotos
      .slice()
      .sort((a, b) => (mode === "old" ? a.t - b.t : b.t - a.t));
  }, [allPhotos, mode]);

  const visiblePhotos = useMemo(
    () => photos.slice(0, Math.min(shown, photos.length)),
    [photos, shown]
  );

  const columns = useMemo(() => {
    const cols = Array.from({ length: colCount }, () => []);
    const heights = new Array(colCount).fill(0);
    visiblePhotos.forEach((p, i) => {
      let k = 0;
      for (let j = 1; j < colCount; j++) {
        if (heights[j] < heights[k]) k = j;
      }
      heights[k] += p.h / p.w;
      cols[k].push({ photo: p, index: i });
    });
    return cols;
  }, [visiblePhotos, colCount]);

  const triggerIndex = useMemo(() => {
    if (visiblePhotos.length >= photos.length) return -1;
    return Math.max(
      0,
      visiblePhotos.length - (CONFIG.batchSize - CONFIG.loadNextAfter) - 1
    );
  }, [visiblePhotos.length, photos.length]);

  const handleLoadMore = useCallback(() => {
    setShown((prev) => Math.min(photos.length, prev + CONFIG.batchSize));
  }, [photos.length]);

  const load = useCallback(async (force = false) => {
    if (loadingRef.current) return;
    const ageMs = Date.now() - lastFetchedRef.current;
    if (!force && knownRef.current.size > 0 && ageMs < CONFIG.refreshSeconds * 1000) {
      return;
    }
    loadingRef.current = true;
    try {
      const { folderId, photos: list } = await fetchPhotosFromDrive(
        CONFIG.folderId,
        CONFIG.apiKey
      );
      const resolvedFolderId = folderId || CONFIG.folderId;
      if (resolvedFolderId) setActiveFolderId(resolvedFolderId);
      lastFetchedRef.current = Date.now();
      writeCache(resolvedFolderId, list);
      const ids = list.map((p) => p.id);
      const changed =
        ids.length !== knownRef.current.size ||
        ids.some((id) => !knownRef.current.has(id));
      if (changed) {
        knownRef.current = new Set(ids);
        setAllPhotos(list);
      }
      if (!list.length) {
        setStatusMsg({
          title: "No photos yet.",
          body: "Add images to the Drive folder. They show up here within a minute.",
        });
      } else {
        setStatusMsg(null);
      }
    } catch (err) {
      if (!knownRef.current.size) {
        setStatusMsg({
          title: "Couldn't load photos.",
          body: `${err.message} — Check that the folder is shared as "Anyone with the link" and that the API key allows the Google Drive API.`,
        });
      }
    } finally {
      loadingRef.current = false;
    }
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(
      load,
      Math.max(15, CONFIG.refreshSeconds) * 1000
    );
    const onVis = () => {
      if (!document.hidden) load();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [load]);

  useEffect(() => {
    let rt;
    const onResize = () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        const next = columnsFor(window.innerWidth);
        setColCount((prev) => (prev !== next ? next : prev));
      }, 150);
    };
    window.addEventListener("resize", onResize);
    return () => {
      clearTimeout(rt);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const showLightboxAt = useCallback(
    (index) => {
      if (!photos.length) return;
      const cur = (index + photos.length) % photos.length;
      setLbIndex(cur);
      const id = photos[cur].id;
      const reqId = ++lbReqRef.current;

      // Show cached compressed preview immediately, then upgrade to full quality
      setLbSrc(thumb(id, PREVIEW_WIDTH));
      const fullImg = new Image();
      const targetFull = fullResUrl(id);
      fullImg.onload = () => {
        if (lbReqRef.current === reqId) setLbSrc(targetFull);
      };
      fullImg.onerror = () => {
        const fallback = thumb(id, 2400);
        const fbImg = new Image();
        fbImg.onload = () => {
          if (lbReqRef.current === reqId) setLbSrc(fallback);
        };
        fbImg.src = fallback;
      };
      fullImg.src = targetFull;

      const nextPhoto = photos[(cur + 1) % photos.length];
      if (nextPhoto) {
        const preload = new Image();
        preload.src = fullResUrl(nextPhoto.id);
      }
    },
    [photos]
  );

  const openLb = useCallback(
    (index) => {
      showLightboxAt(index);
      document.body.style.overflow = "hidden";
      setTimeout(() => closeBtnRef.current?.focus(), 0);
    },
    [showLightboxAt]
  );

  const closeLb = useCallback(() => {
    setLbIndex(null);
    document.body.style.overflow = "";
  }, []);

  useEffect(() => {
    if (lbIndex === null) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") closeLb();
      if (e.key === "ArrowLeft") showLightboxAt(lbIndex - 1);
      if (e.key === "ArrowRight") showLightboxAt(lbIndex + 1);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [lbIndex, closeLb, showLightboxAt]);

  const currentLbPhoto = lbIndex !== null ? photos[lbIndex] : null;
  const waHref =
    "https://wa.me/?text=" +
    encodeURIComponent(
      `${CONFIG.title} - engagement photos\n${window.location.href}`
    );

  return (
    <>
      <header>
        <div className="hero">
          <div className="hero-text">
            <h1 id="title">
              {titleParts.length === 2 ? (
                <>
                  <span>{titleParts[0]}</span>
                  <span className="amp">and</span>
                  <span>{titleParts[1]}</span>
                </>
              ) : (
                CONFIG.title
              )}
            </h1>
            <p className="sub" id="subtitle">
              {CONFIG.subtitle}
            </p>
            <p id="count">
              {photos.length
                ? `${photos.length} photo${photos.length === 1 ? "" : "s"}`
                : ""}
            </p>
            <div className="actions">
              <a
                className="btn fill"
                id="waShare"
                href={waHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                Share on WhatsApp
              </a>
              {activeFolderId && (
                <a
                  className="btn"
                  id="dlAll"
                  href={`https://drive.google.com/drive/folders/${activeFolderId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Download all photos
                </a>
              )}
            </div>
          </div>
        </div>
        <div className="orn" aria-hidden="true">
          <span></span>
        </div>
        <div
          className="filters"
          id="filters"
          role="group"
          aria-label="Sort and filter photos"
        >
          <button
            data-mode="new"
            aria-pressed={mode === "new"}
            onClick={() => {
              setMode("new");
              setShown(CONFIG.batchSize);
              window.scrollTo({ top: 0 });
            }}
          >
            Newest first
          </button>
          <button
            data-mode="old"
            aria-pressed={mode === "old"}
            onClick={() => {
              setMode("old");
              setShown(CONFIG.batchSize);
              window.scrollTo({ top: 0 });
            }}
          >
            Oldest first
          </button>
        </div>
      </header>

      <main>
        <div id="grid" aria-live="polite">
          {columns.map((col, colIdx) => (
            <div className="col" key={colIdx}>
              {col.map(({ photo, index }) => (
                <PhotoTile
                  key={photo.id}
                  photo={photo}
                  index={index}
                  total={photos.length}
                  onOpen={openLb}
                  isTrigger={index === triggerIndex}
                  onTrigger={handleLoadMore}
                />
              ))}
            </div>
          ))}
        </div>
        {statusMsg && (
          <div id="msg">
            <strong>{statusMsg.title}</strong>
            <br />
            {statusMsg.body}
          </div>
        )}
      </main>

      <div
        className={`lb${currentLbPhoto ? " open" : ""}`}
        id="lb"
        role="dialog"
        aria-modal="true"
        aria-label="Photo viewer"
        onClick={(e) => {
          if (e.target === e.currentTarget) closeLb();
        }}
        onTouchStart={(e) => {
          touchStartXRef.current = e.touches[0].clientX;
        }}
        onTouchEnd={(e) => {
          const dx = e.changedTouches[0].clientX - touchStartXRef.current;
          if (Math.abs(dx) > 50 && lbIndex !== null) {
            showLightboxAt(lbIndex + (dx < 0 ? 1 : -1));
          }
        }}
      >
        <button
          className="x"
          id="lbClose"
          aria-label="Close"
          ref={closeBtnRef}
          onClick={closeLb}
        >
          &#10005;
        </button>
        <a
          className="dl"
          id="lbDl"
          aria-label="Download photo"
          href={
            currentLbPhoto
              ? `https://drive.google.com/uc?export=download&id=${currentLbPhoto.id}`
              : "#"
          }
          download=""
        >
          <span aria-hidden="true">&#8681;</span> Download
        </a>
        <button
          className="pv"
          id="lbPrev"
          aria-label="Previous photo"
          onClick={() => lbIndex !== null && showLightboxAt(lbIndex - 1)}
        >
          &#8249;
        </button>
        {currentLbPhoto && (
          <img
            id="lbImg"
            src={lbSrc}
            alt=""
            onError={() => {
              if (!lbSrc.includes("lh3.googleusercontent.com")) {
                setLbSrc(
                  `https://lh3.googleusercontent.com/d/${currentLbPhoto.id}=w1600`
                );
              }
            }}
          />
        )}
        <button
          className="nx"
          id="lbNext"
          aria-label="Next photo"
          onClick={() => lbIndex !== null && showLightboxAt(lbIndex + 1)}
        >
          &#8250;
        </button>
      </div>
    </>
  );
}
