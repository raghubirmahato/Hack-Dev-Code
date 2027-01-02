/** Retained Feishu OpenAPI declarations from satori@662c3daff128b4b610ebbc393bac388679e60010. */
import { type BaseResponse, Internal } from '../internal.ts'

declare module '../internal.ts' {
  interface Internal {
    auth: Auth.Methods
  }
}

export namespace Auth {
  export interface Methods {
    /**
     * \u81ea\u5efa\u5e94\u7528\u83b7\u53d6 tenant_access_token
     * @see https://open.feishu.cn/document/ukTMukTMukTM/ukDNz4SO0MjL5QzM/auth-v3/auth/tenant_access_token_internal
     */
    tenantAccessTokenInternal(body: TenantAccessTokenInternalRequest): Promise<Auth.TenantAccessTokenInternalResponse>
    /**
     * \u81ea\u5efa\u5e94\u7528\u83b7\u53d6 app_access_token
     * @see https://open.feishu.cn/document/ukTMukTMukTM/ukDNz4SO0MjL5QzM/auth-v3/auth/app_access_token_internal
     */
    appAccessTokenInternal(body: AppAccessTokenInternalRequest): Promise<Auth.AppAccessTokenInternalResponse>
    /**
     * \u91cd\u65b0\u83b7\u53d6 app_ticket
     * @see https://open.feishu.cn/document/ukTMukTMukTM/ukDNz4SO0MjL5QzM/auth-v3/auth/app_ticket_resend
     */
    appTicketResend(body: AppTicketResendRequest): Promise<void>
    /**
     * \u5546\u5e97\u5e94\u7528\u83b7\u53d6 app_access_token
     * @see https://open.feishu.cn/document/ukTMukTMukTM/ukDNz4SO0MjL5QzM/auth-v3/auth/app_access_token
     */
    appAccessToken(body: AppAccessTokenRequest): Promise<Auth.AppAccessTokenResponse>
    /**
     * \u5546\u5e97\u5e94\u7528\u83b7\u53d6 tenant_access_token
     * @see https://open.feishu.cn/document/ukTMukTMukTM/ukDNz4SO0MjL5QzM/auth-v3/auth/tenant_access_token
     */
    tenantAccessToken(body: TenantAccessTokenRequest): Promise<Auth.TenantAccessTokenResponse>
  }

  export interface TenantAccessTokenInternalRequest {
    /** \u5e94\u7528\u552f\u4e00\u6807\u8bc6\uff0c\u521b\u5efa\u5e94\u7528\u540e\u83b7\u5f97 */
    app_id: string
    /** \u5e94\u7528\u79d8\u94a5\uff0c\u521b\u5efa\u5e94\u7528\u540e\u83b7\u5f97 */
    app_secret: string
  }

  export interface TenantAccessTokenInternalResponse extends BaseResponse {
    /** \u8bbf\u95ee token */
    tenant_access_token?: string
    /** app_access_token \u8fc7\u671f\u65f6\u95f4 */
    expire?: number
  }

  export interface AppAccessTokenInternalRequest {
    /** \u5e94\u7528\u552f\u4e00\u6807\u8bc6\uff0c\u521b\u5efa\u5e94\u7528\u540e\u83b7\u5f97 */
    app_id: string
    /** \u5e94\u7528\u79d8\u94a5\uff0c\u521b\u5efa\u5e94\u7528\u540e\u83b7\u5f97 */
    app_secret: string
  }

  export interface AppAccessTokenInternalResponse extends BaseResponse {
    /** \u8bbf\u95ee token */
    app_access_token?: string
    /** app_access_token \u8fc7\u671f\u65f6\u95f4 */
    expire?: number
  }

  export interface AppTicketResendRequest {
    /** \u5e94\u7528\u552f\u4e00\u6807\u8bc6\uff0c\u521b\u5efa\u5e94\u7528\u540e\u83b7\u5f97 */
    app_id: string
    /** \u5e94\u7528\u79d8\u94a5\uff0c\u521b\u5efa\u5e94\u7528\u540e\u83b7\u5f97 */
    app_secret: string
  }

  export interface AppAccessTokenRequest {
    /** \u5e94\u7528\u552f\u4e00\u6807\u8bc6\uff0c\u521b\u5efa\u5e94\u7528\u540e\u83b7\u5f97 */
    app_id: string
    /** \u5e94\u7528\u79d8\u94a5\uff0c\u521b\u5efa\u5e94\u7528\u540e\u83b7\u5f97 */
    app_secret: string
    /** \u5e73\u53f0\u5b9a\u65f6\u63a8\u9001\u7ed9\u5e94\u7528\u7684\u4e34\u65f6\u51ed\u8bc1\uff0c\u901a\u8fc7\u4e8b\u4ef6\u76d1\u542c\u673a\u5236\u83b7\u5f97 */
    app_ticket: string
  }

  export interface AppAccessTokenResponse extends BaseResponse {
    /** \u8bbf\u95ee token */
    app_access_token?: string
    /** app_access_token \u8fc7\u671f\u65f6\u95f4 */
    expire?: number
  }

  export interface TenantAccessTokenRequest {
    /** \u5e94\u7528\u552f\u4e00\u6807\u8bc6\uff0c\u521b\u5efa\u5e94\u7528 */
    app_access_token: string
    /** \u5e94\u7528\u79d8\u94a5\uff0c\u521b\u5efa\u5e94\u7528\u540e\u83b7\u5f97 */
    tenant_key: string
  }

  export interface TenantAccessTokenResponse extends BaseResponse {
    /** \u8bbf\u95ee token */
    tenant_access_token?: string
    /** app_access_token \u8fc7\u671f\u65f6\u95f4 */
    expire?: number
  }
}

Internal.define({
  '/auth/v3/tenant_access_token/internal': {
    POST: { name: 'auth.tenantAccessTokenInternal', type: 'raw-json' },
  },
  '/auth/v3/app_access_token/internal': {
    POST: { name: 'auth.appAccessTokenInternal', type: 'raw-json' },
  },
  '/auth/v3/app_ticket/resend': {
    POST: 'auth.appTicketResend',
  },
  '/auth/v3/app_access_token': {
    POST: { name: 'auth.appAccessToken', type: 'raw-json' },
  },
  '/auth/v3/tenant_access_token': {
    POST: { name: 'auth.tenantAccessToken', type: 'raw-json' },
  },
})
