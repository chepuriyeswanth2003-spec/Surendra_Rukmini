export default async function handler(req, res) {
  const folderId = process.env.DRIVE_FOLDER_ID || process.env.VITE_DRIVE_FOLDER_ID;
  const apiKey = process.env.GOOGLE_API_KEY || process.env.VITE_GOOGLE_API_KEY;

  if (!folderId || !apiKey) {
    return res.status(500).json({
      error: "Missing DRIVE_FOLDER_ID or GOOGLE_API_KEY environment variable.",
    });
  }

  try {
    const out = [];
    let token = "";
    do {
      const q = encodeURIComponent(
        `'${folderId}' in parents and mimeType contains 'image/' and trashed=false`
      );
      const fields = encodeURIComponent(
        "nextPageToken,files(id,name,createdTime,imageMediaMetadata(width,height,rotation))"
      );
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=200&orderBy=createdTime%20desc&key=${apiKey}${
        token ? `&pageToken=${token}` : ""
      }`;
      const r = await fetch(url);
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        return res
          .status(r.status)
          .json({ error: (e.error && e.error.message) || `Request failed (${r.status})` });
      }
      const j = await r.json();
      out.push(...(j.files || []));
      token = j.nextPageToken || "";
    } while (token);

    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=120");
    return res.status(200).json({ folderId, files: out });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to fetch photos" });
  }
}
