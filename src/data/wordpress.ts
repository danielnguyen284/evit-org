// Public CMS origin. Set this before building when using a different CMS host.
export const WORDPRESS_SITE_URL = (
  process.env.NEXT_PUBLIC_WORDPRESS_URL || 'https://cms.evitconsulting.com'
).replace(/\/+$/, '');

export const WORDPRESS_API_URL = `${WORDPRESS_SITE_URL}/wp-json/wp/v2`;

// Cached posts and Elementor HTML can retain absolute media URLs from the old
// domain. Rewrite only WordPress assets, leaving email and article links alone.
export function normalizeWordPressMedia<T>(value: T): T {
  if (typeof value === 'string') {
    return value.replace(
      /(?:https?:)?\/\/(?:www\.)?evit-org\.com(?=\/(?:wp-content|wp-includes)(?:\/|$))/gi,
      WORDPRESS_SITE_URL,
    ) as T;
  }
  if (Array.isArray(value)) {
    return value.map(item => normalizeWordPressMedia(item)) as T;
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalizeWordPressMedia(item)]),
    ) as T;
  }
  return value;
}
