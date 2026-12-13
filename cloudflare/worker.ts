import { onRequest as middlewareOnRequest } from '../functions/_middleware';
import { onRequest as apiOnRequest } from '../functions/api/[[path]]';

interface WorkerEnv {
  GB_STUDY_KV?: {
    get(key: string, type?: 'text' | 'json'): Promise<any>;
    put(key: string, value: string): Promise<void>;
  };
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  ASSETS: {
    fetch(req: Request): Promise<Response>;
  };
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    return middlewareOnRequest({
      request,
      next: async () => {
        if (url.pathname.startsWith('/api/')) {
          return apiOnRequest({ request, env });
        }

        let res = await env.ASSETS.fetch(request);
        const isNavMethod = request.method === 'GET' || request.method === 'HEAD';
        const lastSegment = url.pathname.split('/').pop() || '';
        const looksLikeFile = lastSegment.includes('.');

        if (res.status === 404 && isNavMethod && !looksLikeFile) {
          const indexUrl = new URL('/index.html', request.url);
          const indexRes = await env.ASSETS.fetch(new Request(indexUrl.toString(), request));
          if (indexRes.ok) {
            return new Response(indexRes.body, {
              status: 200,
              headers: indexRes.headers,
            });
          }
        }
        return res;
      },
    });
  },
};
