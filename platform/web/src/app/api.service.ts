// HTTP client for the platform API (see backend/src/api/app.ts).
import { HttpClient, HttpEventType, type HttpEvent } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom, map, type Observable } from 'rxjs';
import type { PlatformInfo, SubmissionDetail, SubmissionSummary } from '@coverageiq/shared';

export type UploadEvent = { kind: 'progress'; fraction: number } | { kind: 'done'; submission: SubmissionSummary };

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);

  info(): Promise<PlatformInfo> {
    return firstValueFrom(this.http.get<PlatformInfo>('/api/info'));
  }

  submissions(): Promise<SubmissionSummary[]> {
    return firstValueFrom(this.http.get<SubmissionSummary[]>('/api/submissions'));
  }

  detail(prefix: string): Promise<SubmissionDetail> {
    return firstValueFrom(this.http.get<SubmissionDetail>(`/api/submissions/${encodeURIComponent(prefix)}`));
  }

  reanalyze(prefix: string): Promise<SubmissionSummary> {
    return firstValueFrom(this.http.post<SubmissionSummary>(`/api/submissions/${encodeURIComponent(prefix)}/reanalyze`, {}));
  }

  upload(file: File): Observable<UploadEvent> {
    const form = new FormData();
    form.append('file', file, file.name);
    return this.http
      .post<SubmissionSummary>('/api/submissions', form, { reportProgress: true, observe: 'events' })
      .pipe(
        map((e: HttpEvent<SubmissionSummary>): UploadEvent | null => {
          if (e.type === HttpEventType.UploadProgress) return { kind: 'progress', fraction: e.total ? e.loaded / e.total : 0 };
          if (e.type === HttpEventType.Response && e.body) return { kind: 'done', submission: e.body };
          return null;
        }),
        map(e => e ?? { kind: 'progress' as const, fraction: 0 }),
      );
  }

  pdfUrl(prefix: string): string {
    return `/api/submissions/${encodeURIComponent(prefix)}/pdf`;
  }

  analysisUrl(prefix: string): string {
    return `/api/submissions/${encodeURIComponent(prefix)}/analysis.md`;
  }
}

/** Server error text from an HttpErrorResponse (or anything else). */
export function errorMessage(err: unknown): string {
  const e = err as { error?: { error?: string }; status?: number; message?: string };
  if (e?.error?.error) return e.error.error;
  if (e?.status === 0) return 'The server could not be reached.';
  if (e?.status) return `Request failed (HTTP ${e.status}).`;
  return e?.message ?? String(err);
}
