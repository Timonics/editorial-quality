export interface BlogCategory {
  id: string;
  name: string;
  slug: string;
}

export interface BlogTag {
  id: string;
  name: string;
  slug: string;
}

export interface BlogArticle {
  id: string;
  title: string;
  slug: string;
  excerpt: string | null;
  /** DRAFT, PUBLISHED or ARCHIVED. */
  status: string;
  publishedAt: string | null;
  categoryId: string | null;
  /** Tag names. */
  tags: string[];
}

export interface BlogCategoriesData {
  blogCategories: BlogCategory[];
}

export interface BlogTagsData {
  blogTags: BlogTag[];
}

export interface BlogArticlesData {
  blogArticles: BlogArticle[];
}

export const BLOG_CATEGORIES_QUERY = /* GraphQL */ `
  query BlogCategories($clientKey: String!) {
    blogCategories(clientKey: $clientKey) {
      id
      name
      slug
    }
  }
`;

export const BLOG_TAGS_QUERY = /* GraphQL */ `
  query BlogTags($clientKey: String!) {
    blogTags(clientKey: $clientKey) {
      id
      name
      slug
    }
  }
`;

export const BLOG_ARTICLES_QUERY = /* GraphQL */ `
  query BlogArticles($clientKey: String!, $categoryId: String, $limit: Int) {
    blogArticles(clientKey: $clientKey, categoryId: $categoryId, limit: $limit) {
      id
      title
      slug
      excerpt
      status
      publishedAt
      categoryId
      tags
    }
  }
`;
