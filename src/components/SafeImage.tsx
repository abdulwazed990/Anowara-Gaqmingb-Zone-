import React, { useEffect, useState } from 'react';
import { IMAGE_ASSETS } from '../lib/seedData';

interface SafeImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  src?: string;
  fallbackSrc?: string;
}

export const SafeImage: React.FC<SafeImageProps> = ({
  src,
  fallbackSrc = IMAGE_ASSETS.stationShowcase,
  alt = '',
  className = '',
  loading = 'lazy',
  decoding = 'async',
  ...rest
}) => {
  const [resolvedSrc, setResolvedSrc] = useState<string>(src || fallbackSrc);

  useEffect(() => {
    setResolvedSrc(src || fallbackSrc);
  }, [src, fallbackSrc]);

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      loading={loading}
      decoding={decoding}
      referrerPolicy="no-referrer"
      onError={() => {
        if (resolvedSrc !== fallbackSrc) {
          setResolvedSrc(fallbackSrc);
        }
      }}
      className={className}
      {...rest}
    />
  );
};
