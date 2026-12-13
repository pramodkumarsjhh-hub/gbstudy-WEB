import { useEffect, useState } from 'react';

export const GB_EMBLEM_URL = '/gb-study-icon.png';
export const GB_OWNER_AVATAR_URL = '/gb-study-icon.png';

export function SafeAppLogo({
  src,
  alt,
  name,
  width = 512,
  height = 512,
  loading = 'lazy',
  fetchPriority = 'auto',
  className = 'w-full h-full bg-zinc-950 object-cover group-hover:scale-110 transition-transform duration-500',
}: {
  src: string | null | undefined;
  alt: string;
  name: string;
  width?: number;
  height?: number;
  loading?: 'eager' | 'lazy';
  fetchPriority?: 'high' | 'low' | 'auto';
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <span className="flex h-full w-full items-center justify-center bg-zinc-900 text-xs font-extrabold tracking-wider text-zinc-200">
        {name.slice(0, 2).toUpperCase()}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading={loading}
      decoding="async"
      fetchPriority={fetchPriority}
      width={width}
      height={height}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
