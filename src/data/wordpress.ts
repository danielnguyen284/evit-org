// Public CMS origin. Set this before building when using a different CMS host.
export const WORDPRESS_SITE_URL = (
  process.env.NEXT_PUBLIC_WORDPRESS_URL || 'https://cms.evitconsulting.com'
).replace(/\/+$/, '');

export const WORDPRESS_API_URL = `${WORDPRESS_SITE_URL}/wp-json/wp/v2`;

// Cached posts and Elementor HTML can retain absolute media URLs from the old
// domain, and older articles still use the former company name. Rewrite only
// WordPress assets and the written name, leaving email, article links, file
// names and social handles (evit-org, EVIT-Organisation.png) alone.
export function normalizeWordPressContent<T>(value: T): T {
  if (typeof value === 'string') {
    return value
      .replace(
        /(?:https?:)?\/\/(?:www\.)?evit-org\.com(?=\/(?:wp-content|wp-includes)(?:\/|$))/gi,
        WORDPRESS_SITE_URL,
      )
      .replace(/\bEVIT(?:\s|&nbsp;|&#160;)+Org(?:ani[sz]ation)?\b/gi, 'EVIT Consulting') as T;
  }
  if (Array.isArray(value)) {
    return value.map(item => normalizeWordPressContent(item)) as T;
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalizeWordPressContent(item)]),
    ) as T;
  }
  return value;
}
