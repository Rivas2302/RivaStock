// Validate the bounded, authenticated Bridge interpretation before passing it to Postgres.
export function validSemanticPlan(value:unknown):boolean {
  if(!value || typeof value!=='object' || Array.isArray(value)) return false;
  const p=value as Record<string,unknown>;
  if(!['product','delivery','purchase','information','photo','greeting','other'].includes(String(p.intent))
    || !['retail','wholesale','unknown'].includes(String(p.audience))
    || !['keep','new','none'].includes(String(p.reference)) || typeof p.selected!=='boolean') return false;
  const limits:Record<string,number>={audienceQuote:300,productQuery:180,productQuote:180,locality:80,localityQuote:180,retrievalQuery:300};
  return Object.entries(limits).every(([key,max])=>typeof p[key]==='string' && (p[key] as string).length<=max)
    && String(p.retrievalQuery).trim().length>=2;
}
