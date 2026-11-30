import { X509Certificate } from 'node:crypto';

export const KEYCLOAK_IMAGE='quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3';
export function schoolOrigin(value){
  const url=new URL(value);
  if((!/^[a-z0-9.-]+$/i.test(url.hostname)&&!/^\[[0-9a-f:]+\]$/i.test(url.hostname)) || url.origin!==value || url.username || url.password || (url.protocol!=='https:' && !(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))))throw new Error('Use an HTTPS school origin, or loopback HTTP for local development.');
  return url.origin;
}
export function realmConfiguration(origin,secret,realm='netforge'){
  schoolOrigin(origin);
  if(!/^[a-z][a-z0-9-]{0,63}$/.test(realm)||typeof secret!=='string'||secret.length<32)throw new Error('Invalid realm or client secret.');
  return {
    realm,enabled:true,displayName:'NetForge school sign-in',sslRequired:origin.startsWith('https:')?'all':'none',
    registrationAllowed:false,resetPasswordAllowed:false,loginWithEmailAllowed:false,duplicateEmailsAllowed:false,
    editUsernameAllowed:false,bruteForceProtected:true,failureFactor:5,waitIncrementSeconds:60,maxFailureWaitSeconds:900,
    accessTokenLifespan:300,ssoSessionIdleTimeout:1800,ssoSessionMaxLifespan:28800,revokeRefreshToken:true,refreshTokenMaxReuse:0,
    passwordPolicy:'length(14) and notUsername(undefined) and passwordHistory(5)',
    eventsEnabled:true,eventsExpiration:604800,adminEventsEnabled:true,adminEventsDetailsEnabled:false,
    components:{'org.keycloak.userprofile.UserProfileProvider':[{providerId:'declarative-user-profile',config:{'kc.user.profile.config':[JSON.stringify({attributes:[
      {name:'username',displayName:'Username',validations:{length:{min:1,max:255},'username-prohibited-characters':{}},permissions:{view:['admin','user'],edit:['admin']},multivalued:false},
      {name:'email',displayName:'Email',validations:{email:{},length:{max:255}},permissions:{view:['admin','user'],edit:['admin','user']},multivalued:false},
      ...['firstName','lastName'].map(name=>({name,displayName:name==='firstName'?'First name':'Last name',validations:{length:{max:100}},permissions:{view:['admin','user'],edit:['admin','user']},multivalued:false})),
    ]})]}}]},
    clients:[{clientId:'netforge-school',name:'NetForge classroom',enabled:true,protocol:'openid-connect',publicClient:false,
      secret,standardFlowEnabled:true,implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:false,
      fullScopeAllowed:false,redirectUris:[origin+'/api/v1/session/callback'],webOrigins:[origin],
      attributes:{'pkce.code.challenge.method':'S256','id.token.signed.response.alg':'RS256'},
      defaultClientScopes:['profile','basic'],optionalClientScopes:[],
      protocolMappers:[{name:'Authentication methods',protocol:'openid-connect',protocolMapper:'oidc-amr-mapper',consentRequired:false,
        config:{'id.token.claim':'true','access.token.claim':'false','userinfo.token.claim':'false'}}]}],
    // Never auto-link by email/name. A collision is a hard failure, resolved by the school operator.
    browserFlow:'netforge-browser',
    authenticatorConfig:[{alias:'netforge-otp-reference',config:{'default.reference.value':'mfa','default.reference.maxAge':'28800'}}],
    authenticationFlows:[
      {alias:'netforge-first-broker',description:'Stable SAML identity; refuse existing-account collisions',providerId:'basic-flow',topLevel:true,builtIn:false,
        authenticationExecutions:[{authenticator:'idp-create-user-if-unique',requirement:'REQUIRED',priority:10,authenticatorFlow:false,userSetupAllowed:false}]},
      {alias:'netforge-browser',description:'School password and authenticator, or federated sign-in',providerId:'basic-flow',topLevel:true,builtIn:false,
        authenticationExecutions:[
          {authenticator:'auth-cookie',requirement:'ALTERNATIVE',priority:10,authenticatorFlow:false,userSetupAllowed:false},
          {authenticator:'identity-provider-redirector',requirement:'ALTERNATIVE',priority:20,authenticatorFlow:false,userSetupAllowed:false},
          {flowAlias:'netforge-forms',requirement:'ALTERNATIVE',priority:30,authenticatorFlow:true,userSetupAllowed:false}]},
      {alias:'netforge-forms',providerId:'basic-flow',topLevel:false,builtIn:false,authenticationExecutions:[
        {authenticator:'auth-username-password-form',requirement:'REQUIRED',priority:10,authenticatorFlow:false,userSetupAllowed:false},
        {authenticator:'auth-otp-form',authenticatorConfig:'netforge-otp-reference',requirement:'REQUIRED',priority:20,authenticatorFlow:false,userSetupAllowed:true}]},
      {alias:'netforge-broker-otp',description:'Additional school authenticator after SAML identity',providerId:'basic-flow',topLevel:true,builtIn:false,
        authenticationExecutions:[{authenticator:'auth-otp-form',authenticatorConfig:'netforge-otp-reference',requirement:'REQUIRED',priority:10,authenticatorFlow:false,userSetupAllowed:true}]},
    ],
  };
}
export function samlConfiguration(input,issuer,{local=false}={}){
  if(!input||typeof input!=='object'||!Object.keys(input).every(k=>['alias','name','entityId','ssoUrl','certificates','logoutUrl','profileAttributes'].includes(k)))throw new Error('Unknown SAML configuration field.');
  const {alias,name,entityId,ssoUrl,certificates,logoutUrl}=input;
  if(typeof alias!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(alias)||typeof name!=='string'||name.length<1||name.length>100||typeof entityId!=='string'||entityId.length<1||entityId.length>2048||/[\x00-\x20]/.test(entityId))throw new Error('Supply a stable provider alias, display name and entity ID.');
  profileMappers(alias,input.profileAttributes);
  for(const value of [ssoUrl,...(logoutUrl?[logoutUrl]:[])]){
    const u=new URL(value);
    if(u.username||u.password||u.hash||(u.protocol!=='https:'&&!(local&&u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))))throw new Error('SAML endpoints require HTTPS; local tests may use loopback.');
  }
  if(!Array.isArray(certificates)||certificates.length<1||certificates.length>3)throw new Error('Provide one to three trusted PEM signing certificates, including rollover keys when needed.');
  const pem=certificates.map(value=>{
    if(typeof value!=='string'||value.length>20000)throw new Error('Invalid SAML signing certificate.');
    const c=new X509Certificate(value);
    if(Date.parse(c.validFrom)>Date.now()||Date.parse(c.validTo)<Date.now())throw new Error('SAML signing certificates must be currently valid.');
    if(c.publicKey.asymmetricKeyType!=='rsa'||(c.publicKey.asymmetricKeyDetails?.modulusLength??0)<2048)throw new Error('SAML signing certificates require RSA keys of at least 2048 bits.');
    return c.raw.toString('base64');
  });
  return {alias,displayName:name,providerId:'saml',enabled:true,trustEmail:false,storeToken:false,addReadTokenRoleOnCreate:false,
    linkOnly:false,firstBrokerLoginFlowAlias:'netforge-first-broker',postBrokerLoginFlowAlias:'netforge-broker-otp',config:{
      entityId:issuer,idpEntityId:entityId,singleSignOnServiceUrl:ssoUrl,...(logoutUrl?{singleLogoutServiceUrl:logoutUrl}:{}),
      validateSignature:'true',signingCertificate:pem.join(','),wantAssertionsSigned:'true',wantAuthnRequestsSigned:'true',
      signatureAlgorithm:'RSA_SHA256',postBindingResponse:'true',postBindingAuthnRequest:'true',
      nameIDPolicyFormat:'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',principalType:'SUBJECT',allowCreate:'true',
      syncMode:'FORCE',signSpMetadata:'true',allowedClockSkew:'30',xmlSigKeyInfoKeyNameTransformer:'KEY_ID',
    }};
}
export function subjectMapper(alias){return {name:'Stable subject username',identityProviderAlias:alias,identityProviderMapper:'saml-username-idp-mapper',config:{template:'${ALIAS}.${NAMEID}',target:'LOCAL',syncMode:'INHERIT'}};}
export function profileMappers(alias,attributes={firstName:'givenName',lastName:'surname'}){
  if(!attributes||typeof attributes!=='object'||Array.isArray(attributes)||Object.entries(attributes).some(([key,value])=>!['firstName','lastName','email'].includes(key)||typeof value!=='string'||value.length<1||value.length>512||/[\x00-\x20]/.test(value)))throw new Error('Profile attributes may map firstName, lastName and optional email to named SAML attributes.');
  return Object.entries(attributes).map(([property,attribute])=>({name:'NetForge profile '+property,identityProviderAlias:alias,identityProviderMapper:'saml-user-attribute-idp-mapper',config:{'attribute.name':attribute,'user.attribute':property,syncMode:'INHERIT'}}));
}
