import type { AppItem } from './types';

export interface ResolvedFrameTarget {
  app: AppItem;
  slot: number;
  baseUrl: URL;
}

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
]);

const FRAME_BLOCKING_HEADERS = new Set([
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'x-content-security-policy',
  'x-webkit-csp',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
  'report-to',
  'nel',
]);

export function isDisallowedProxyHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  return /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
}

export function normalizeFrameCandidateUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed.replace(/^\/+/, '')}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isDisallowedProxyHost(parsed.hostname)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function resolveAppFrameTarget(
  app: AppItem | undefined | null,
  slotParam: string | number | undefined,
): ResolvedFrameTarget | null {
  if (!app || app.is_active === false) return null;
  const candidates = [app.app_url, app.app_url_2, app.app_url_3, app.app_url_4]
    .map((u) => normalizeFrameCandidateUrl(u))
    .filter((u): u is string => Boolean(u));
  if (!candidates.length) return null;

  const parsedSlot = Number(slotParam);
  const safeSlot =
    Number.isInteger(parsedSlot) && parsedSlot >= 1
      ? Math.min(parsedSlot, candidates.length)
      : 1;
  const chosenHref = candidates[safeSlot - 1];
  try {
    return {
      app,
      slot: safeSlot,
      baseUrl: new URL(chosenHref),
    };
  } catch {
    return null;
  }
}

export function buildUpstreamFrameTargetUrl(
  baseUrl: URL,
  subPath: string,
  search: string,
): URL {
  const normalizedSub = subPath.startsWith('/') ? subPath : `/${subPath}`;
  const basePath = baseUrl.pathname || '/';
  if (basePath === '/' || basePath === '') {
    return new URL(`${baseUrl.origin}${normalizedSub}${search}`);
  }
  const cleanBase = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
  const joinedPath = normalizedSub === '/' ? `${cleanBase}/` : `${cleanBase}${normalizedSub}`;
  return new URL(`${baseUrl.origin}${joinedPath}${search}`);
}

export function filterInboundFrameCookies(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader || !cookieHeader.trim()) return null;
  const kept = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const eq = part.indexOf('=');
      const name = (eq >= 0 ? part.slice(0, eq) : part).trim();
      return name !== '__gb_cf_shield' && name !== '__gb_cf_human';
    });
  return kept.length ? kept.join('; ') : null;
}

export function rewriteFrameSetCookie(
  rawCookie: string,
  framePrefix: string,
  isHttps: boolean,
): string {
  let updated = rawCookie.replace(/;\s*Domain=[^;]*/gi, '');
  if (/;\s*Path=[^;]*/i.test(updated)) {
    updated = updated.replace(/;\s*Path=[^;]*/gi, `; Path=${framePrefix}/`);
  } else {
    updated = `${updated}; Path=${framePrefix}/`;
  }
  if (!isHttps) {
    updated = updated.replace(/;\s*Secure\b/gi, '');
  }
  return updated;
}

export function rewriteUpstreamRedirectLocation(
  locationHeader: string,
  upstreamOrigin: string,
  framePrefix: string,
): string {
  const trimmed = locationHeader.trim();
  if (!trimmed) return trimmed;
  if (trimmed.startsWith(`${framePrefix}/`) || trimmed === framePrefix) {
    return trimmed;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return `${framePrefix}${trimmed}`;
  }
  if (trimmed.startsWith(`${upstreamOrigin}/`) || trimmed === upstreamOrigin) {
    const rest = trimmed.slice(upstreamOrigin.length) || '/';
    return `${framePrefix}${rest}`;
  }
  return trimmed;
}

export function shouldCopyFrameResponseHeader(name: string): boolean {
  const low = name.toLowerCase();
  if (low === 'set-cookie' || low === 'location') return false;
  return !HOP_BY_HOP_HEADERS.has(low) && !FRAME_BLOCKING_HEADERS.has(low);
}

export function buildFrameRuntimeShimScript(framePrefix: string, upstreamOrigin: string): string {
  const prefixLit = JSON.stringify(framePrefix);
  const originLit = JSON.stringify(upstreamOrigin);
  return `<script>(function(){var P=${prefixLit},U=${originLit};function rw(v){if(typeof v!=="string")return v;if(!v||v[0]==="#"||/^(?:data|blob|javascript|mailto|tel):/i.test(v))return v;var o=window.location.origin;if(v.indexOf(P+"/")===0||v===P||v.indexOf(o+P+"/")===0||v===o+P)return v;if(v.indexOf(U+"/")===0||v===U)return o+P+(v.slice(U.length)||"/");if(v.indexOf(o+"/")===0)return o+P+v.slice(o.length);if(v[0]==="/"&&v[1]!=="/")return P+v;return v;}var of=window.fetch;if(typeof of==="function"){window.fetch=function(i,n){try{if(typeof i==="string"){i=rw(i);}else if(typeof URL!=="undefined"&&i instanceof URL){i=rw(i.href);}else if(typeof Request!=="undefined"&&i instanceof Request){var nu=rw(i.url);if(nu!==i.url)i=new Request(nu,i);}}catch(e){}return of.call(this,i,n);};}if(typeof XMLHttpRequest!=="undefined"){var oo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){try{if(typeof u==="string")arguments[1]=rw(u);else if(u&&typeof u.href==="string")arguments[1]=rw(u.href);}catch(e){}return oo.apply(this,arguments);};}if(typeof EventSource!=="undefined"){var OES=window.EventSource;window.EventSource=function(u,c){return new OES(typeof u==="string"?rw(u):u,c);};window.EventSource.prototype=OES.prototype;}if(typeof Navigator!=="undefined"&&Navigator.prototype.sendBeacon){var ob=Navigator.prototype.sendBeacon;Navigator.prototype.sendBeacon=function(u,d){return ob.call(this,typeof u==="string"?rw(u):u,d);};}if(typeof Worker!=="undefined"){var OW=window.Worker;window.Worker=function(u,o){return new OW(typeof u==="string"?rw(u):u,o);};window.Worker.prototype=OW.prototype;}function wp(Pr,pr){if(!Pr)return;var d=Object.getOwnPropertyDescriptor(Pr,pr);if(d&&d.set&&d.get){Object.defineProperty(Pr,pr,{configurable:true,enumerable:d.enumerable,get:function(){return d.get.call(this);},set:function(v){return d.set.call(this,typeof v==="string"?rw(v):v);}});}}if(typeof HTMLScriptElement!=="undefined")wp(HTMLScriptElement.prototype,"src");if(typeof HTMLLinkElement!=="undefined")wp(HTMLLinkElement.prototype,"href");if(typeof HTMLImageElement!=="undefined")wp(HTMLImageElement.prototype,"src");if(typeof HTMLMediaElement!=="undefined")wp(HTMLMediaElement.prototype,"src");if(typeof HTMLSourceElement!=="undefined")wp(HTMLSourceElement.prototype,"src");if(typeof HTMLIFrameElement!=="undefined")wp(HTMLIFrameElement.prototype,"src");if(typeof HTMLAnchorElement!=="undefined")wp(HTMLAnchorElement.prototype,"href");if(typeof HTMLFormElement!=="undefined")wp(HTMLFormElement.prototype,"action");var osa=Element.prototype.setAttribute;Element.prototype.setAttribute=function(n,v){var l=String(n).toLowerCase();if((l==="src"||l==="href"||l==="action"||l==="poster")&&typeof v==="string"){v=rw(v);}return osa.call(this,n,v);};var ops=history.pushState,ors=history.replaceState;history.pushState=function(s,t,u){if(typeof u==="string")u=rw(u);return ops.call(this,s,t,u);};history.replaceState=function(s,t,u){if(typeof u==="string")u=rw(u);return ors.call(this,s,t,u);};var owo=window.open;window.open=function(u,t,f){if(typeof u==="string")u=rw(u);return owo.call(this,u,t,f);};})();</script>`;
}

export function rewriteHtmlForFrame(
  html: string,
  framePrefix: string,
  upstreamOrigin: string,
): string {
  const prefixNoLead = framePrefix.replace(/^\//, '');
  const escapedOrigin = upstreamOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  let out = html.replace(/<base\b[^>]*>/gi, '');

  // Rewrite root-relative attribute values (e.g. href="/assets/...", src="/logo.png")
  out = out.replace(
    /\b(href|src|action|poster)=("|')\/(?!\/)/gi,
    (match, attr: string, quote: string, offset: number, full: string) => {
      const rest = full.slice(offset + match.length);
      if (rest.startsWith(`${prefixNoLead}/`) || rest.startsWith(prefixNoLead)) {
        return match;
      }
      return `${attr}=${quote}${framePrefix}/`;
    },
  );

  // Rewrite explicit upstream origin links inside attributes
  out = out.replace(
    new RegExp(`\\b(href|src|action|poster)=("|')${escapedOrigin}(?=/|"|')`, 'gi'),
    `$1=$2${framePrefix}`,
  );

  const injection = `<base href="${framePrefix}/">${buildFrameRuntimeShimScript(framePrefix, upstreamOrigin)}`;
  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/<head\b[^>]*>/i, (headTag) => `${headTag}${injection}`);
  } else if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/<html\b[^>]*>/i, (htmlTag) => `${htmlTag}<head>${injection}</head>`);
  } else {
    out = `${injection}${out}`;
  }

  return out;
}

export function rewriteCssForFrame(css: string, framePrefix: string): string {
  const prefixNoLead = framePrefix.replace(/^\//, '');
  let out = css.replace(
    /url\(\s*(['"]?)\/(?!\/)/gi,
    (match, quote: string, offset: number, full: string) => {
      const rest = full.slice(offset + match.length);
      if (rest.startsWith(`${prefixNoLead}/`)) return match;
      return `url(${quote}${framePrefix}/`;
    },
  );
  out = out.replace(
    /@import\s+(['"])\/(?!\/)/gi,
    (match, quote: string, offset: number, full: string) => {
      const rest = full.slice(offset + match.length);
      if (rest.startsWith(`${prefixNoLead}/`)) return match;
      return `@import ${quote}${framePrefix}/`;
    },
  );
  return out;
}

export function rewriteJsForFrame(js: string, upstreamUrl: URL): string {
  const hostnameLit = `(${JSON.stringify(upstreamUrl.hostname)})`;
  const hostLit = `(${JSON.stringify(upstreamUrl.host)})`;
  const referrerLit = `(${JSON.stringify(`${upstreamUrl.origin}/`)})`;

  return js
    .replace(
      /(?<![.\w$'"`\\])(?:(?:window|self|globalThis)\.)?location\.hostname\b(?!\s*=[^=])/g,
      hostnameLit,
    )
    .replace(
      /(?<![.\w$'"`\\])(?:(?:window|self|globalThis)\.)?location\.host\b(?!\s*=[^=])/g,
      hostLit,
    )
    .replace(/(?<![.\w$'"`\\])document\.referrer\b(?!\s*=[^=])/g, referrerLit);
}
