import { describe, expect, it } from 'vitest';
import { microphoneIssueFromError, microphonePolicyAllowed } from './microphone';

describe('microphone access', () => {
  it('detects a policy block and handles browsers without the policy API', () => {
    expect(microphonePolicyAllowed({featurePolicy:{allowsFeature:()=>false}} as unknown as Document)).toBe(false);
    expect(microphonePolicyAllowed({permissionsPolicy:{allowsFeature:()=>true}} as unknown as Document)).toBe(true);
    expect(microphonePolicyAllowed({} as Document)).toBeNull();
    expect(microphonePolicyAllowed({featurePolicy:{features:()=>[],allowsFeature:()=>false}} as unknown as Document)).toBeNull();
  });
  it('distinguishes permission, device and constraint failures', () => {
    expect(microphoneIssueFromError({name:'NotAllowedError'})).toBe('blocked');
    expect(microphoneIssueFromError({name:'NotFoundError'})).toBe('missing');
    expect(microphoneIssueFromError({name:'NotReadableError'})).toBe('busy');
    expect(microphoneIssueFromError({name:'OverconstrainedError'})).toBe('constraints');
    expect(microphoneIssueFromError(null)).toBe('unknown');
  });
});
