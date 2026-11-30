export const LTI='https://purl.imsglobal.org/spec/lti/claim/';
export const DL='https://purl.imsglobal.org/spec/lti-dl/claim/';
export const AGS='https://purl.imsglobal.org/spec/lti-ags/';
export const NRPS='https://purl.imsglobal.org/spec/lti-nrps/';
export interface LtiRegistration {
  tenant_id:string;id:string;name:string;issuer:string;client_id:string;deployment_id:string;
  authorization_url:string;jwks_url:string;token_url:string;service_origins:string[];
  provision_instructors:boolean;enabled:boolean;revision:number;created_by:string;
}
export interface LtiContext {id:string;registration_id:string;external_id:string;class_id:string;names_url:string|null}
export interface DeepLinkSettings {returnUrl:string;data?:string;multiple:boolean;lineitem:boolean}
export interface LtiLaunch {id:string;context_id:string;user_id:string;message_type:'LtiResourceLinkRequest'|'LtiDeepLinkingRequest';assignment_id:string|null;deep_link:DeepLinkSettings|null;expires_at:Date;completed_at:Date|null}
