export type MicrophoneIssue = 'policy' | 'blocked' | 'missing' | 'busy' | 'secure' | 'unsupported' | 'constraints' | 'unknown';

type Policy = { allowsFeature: (feature:string)=>boolean; features?: ()=>string[] };

// Some browsers expose the older featurePolicy name or do not expose this API.
export function microphonePolicyAllowed(doc:Document = document):boolean | null {
  const policyDoc=doc as Document & {permissionsPolicy?:Policy; featurePolicy?:Policy};
  const policy=policyDoc.permissionsPolicy ?? policyDoc.featurePolicy;
  if (!policy?.allowsFeature) return null;
  try {
    if (policy.features && !policy.features().includes('microphone')) return null;
    return policy.allowsFeature('microphone');
  } catch { return null; }
}

export function microphoneIssueFromError(error:unknown):MicrophoneIssue {
  const name=error && typeof error === 'object' && 'name' in error ? String(error.name) : '';
  switch (name) {
    case 'NotAllowedError': case 'PermissionDeniedError': case 'SecurityError': return 'blocked';
    case 'NotFoundError': case 'DevicesNotFoundError': return 'missing';
    case 'NotReadableError': case 'TrackStartError': case 'AbortError': return 'busy';
    case 'OverconstrainedError': case 'ConstraintNotSatisfiedError': return 'constraints';
    default: return 'unknown';
  }
}
