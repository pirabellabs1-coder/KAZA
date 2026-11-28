"use client";

// =============================================================================
// Kaabo — VideoUploader : vidéo filmée du logement (MP4 / MOV / WEBM, ≤ 200 Mo,
// ≤ 3 min). Envoi DIRECT navigateur → S3 via un POST présigné obtenu par la
// server action `createVideoUploadTicket`, avec barre de progression.
// =============================================================================

import { useRef, useState } from "react";
import { Loader2, Trash2, Upload, Video } from "lucide-react";

import { createVideoUploadTicket } from "@/actions/property-videos";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const ACCEPT = ["video/mp4", "video/quicktime", "video/webm"];
const MAX_BYTES = 200 * 1024 * 1024;
const MAX_SECONDS = 180;

export interface UploadedVideo {
  url: string;
  path: string;
}

interface VideoUploaderProps {
  value: UploadedVideo | null;
  onChange: (video: UploadedVideo | null) => void;
}

/** Durée de la vidéo lue localement (avant l'envoi). */
function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement("video");
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(el.duration) ? el.duration : null);
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    el.src = url;
  });
}

function uploadWithProgress(
  url: string,
  form: FormData,
  onProgress: (pct: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`HTTP ${xhr.status}`));
    xhr.onerror = () => reject(new Error("Erreur réseau"));
    xhr.send(form);
  });
}

export function VideoUploader({ value, onChange }: VideoUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleFile(file: File) {
    setError(null);
    if (!ACCEPT.includes(file.type)) {
      setError("Format non supporté : utilisez MP4, MOV ou WEBM.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("Vidéo trop lourde (200 Mo maximum).");
      return;
    }
    const duration = await readDuration(file);
    if (duration !== null && duration > MAX_SECONDS) {
      setError("Vidéo trop longue (3 minutes maximum).");
      return;
    }

    setProgress(0);
    try {
      const ticket = await createVideoUploadTicket({ contentType: file.type, size: file.size });
      if (!ticket.success) {
        setError(ticket.error);
        setProgress(null);
        return;
      }
      const form = new FormData();
      for (const [k, v] of Object.entries(ticket.data.fields)) form.append(k, v);
      form.append("file", file); // doit être le dernier champ
      await uploadWithProgress(ticket.data.url, form, setProgress);
      onChange({ url: ticket.data.publicUrl, path: ticket.data.path });
    } catch {
      setError("L'envoi de la vidéo a échoué. Vérifiez votre connexion et réessayez.");
    } finally {
      setProgress(null);
    }
  }

  if (value) {
    return (
      <div className="space-y-2">
        <video
          src={value.url}
          controls
          preload="metadata"
          playsInline
          className="aspect-video w-full rounded-xl bg-black"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onChange(null)}
          className="text-rose-600 hover:text-rose-700"
        >
          <Trash2 className="mr-1.5 size-4" />
          Retirer la vidéo
        </Button>
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={progress !== null}
        className={cn(
          "flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border p-6 text-center transition-colors hover:border-kaza-blue hover:bg-kaza-blue/5",
          progress !== null && "cursor-wait opacity-80",
        )}
      >
        {progress !== null ? (
          <>
            <Loader2 className="size-6 animate-spin text-kaza-blue" />
            <span className="text-sm font-medium text-foreground">Envoi en cours… {progress} %</span>
            <span
              className="h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span className="block h-full bg-kaza-blue transition-all" style={{ width: `${progress}%` }} />
            </span>
          </>
        ) : (
          <>
            <Video className="size-6 text-muted-foreground" />
            <span className="text-sm font-medium text-foreground">Filmez le logement et ajoutez la vidéo</span>
            <span className="text-xs text-muted-foreground">MP4, MOV ou WEBM · 3 min et 200 Mo maximum</span>
            <span className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-kaza-blue">
              <Upload className="size-3.5" /> Choisir une vidéo
            </span>
          </>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT.join(",")}
        className="sr-only"
        aria-label="Choisir une vidéo du logement"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void handleFile(f);
        }}
      />
      {error && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
