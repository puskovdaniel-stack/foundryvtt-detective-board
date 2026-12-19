// Resolve journal links in an Item's public description and copy all permitted text pages.
// The copied description is a snapshot, not a live journal reference.

function descriptionFields(item) {
  const system=item?.system || {};
  const roots=[system.description,system.details?.description,system.notes,system.content,item?.description];
  const values=[];
  const seen=new Set();
  function visit(value,depth=0) {
    if(typeof value==="string") {values.push(value);return;}
    if(!value || typeof value!=="object" || depth>2 || seen.has(value))return;
    seen.add(value);
    // Do not traverse arbitrary system or GM-only fields for unpublished secrets.
    for(const key of ["value","content","text","html","public","description"])
      if(Object.prototype.hasOwnProperty.call(value,key)) visit(value[key],depth+1);
  }
  for(const root of roots) visit(root);
  return values;
}
function normalizeJournalUuid(input) {
  const target=String(input||"").trim().replace(/\s+(?:inline|block|cite)\b.*$/i,"").split("#")[0];
  if(/^JournalEntry\.[^\s]+$/i.test(target))return target;
  if(/^Compendium\.[^\s]+\.JournalEntry(?:Page)?\.[^\s]+$/i.test(target))return target;
  return null;
}
export function journalLinksInItem(item) {
  const result=[],seen=new Set();
  const push=ref=>{
    const normalized=normalizeJournalUuid(ref);
    if(normalized && !seen.has(normalized)) {seen.add(normalized);result.push(normalized);}
  };
  for(const text of descriptionFields(item)) {
    const inline= /@(UUID|Embed|JournalEntry)\[([^\]]+)\]/gi;
    let match;
    while((match=inline.exec(text))) {
      if(match[1].toLowerCase()==="journalentry")push("JournalEntry."+match[2].trim());
      else push(match[2]);
    }
    const rich=/<a\b[^>]*\bdata-uuid\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/gi;
    while((match=rich.exec(text)))push(match[1]||match[2]);
  }
  return result;
}
export function journalHtmlToText(source="") {
  const entities={amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:" ",hellip:"...",mdash:"-",ndash:"-"};
  return String(source||"")
    .replace(/<!--[\s\S]*?-->/g,"")
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,"")
    .replace(/<br\b[^>]*\/?>/gi,"\n")
    .replace(/<li\b[^>]*>/gi,"\n- ")
    .replace(/<\/(?:p|div|section|article|blockquote|h[1-6]|li|ul|ol|table|tr|pre)\s*>/gi,"\n")
    .replace(/<\/(?:td|th)\s*>/gi,"\t")
    .replace(/<[^>]+>/g,"")
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi,(_,entity)=>{
      if(entity[0]==="#") {
        const hex=/^#x/i.test(entity);
        const code=Number.parseInt(entity.slice(hex?2:1),hex?16:10);
        return Number.isInteger(code)&&code>=0&&code<=0x10ffff&&!(code>=0xd800&&code<=0xdfff)
          ? String.fromCodePoint(code) : "";
      }
      return entities[entity.toLowerCase()]??"&"+entity+";";
    })
    .replace(/\r\n?/g,"\n")
    .replace(/[ \t]+\n/g,"\n")
    .replace(/\n[ \t]+/g,"\n")
    .replace(/\n{3,}/g,"\n\n")
    .trim();
}
function readPage(page) {
  const text=page?.text;
  const raw=typeof text?.content==="string" && text.content.trim()
    ? text.content : (text?.markdown||"");
  return journalHtmlToText(raw);
}
function canObserve(document,user) {
  return !!document?.testUserPermission?.(user,"OBSERVER")
    && (!(document.parent?.documentName==="JournalEntry")
      || !!document.parent.testUserPermission?.(user,"OBSERVER"));
}
export async function linkedJournalTextFromItem(item,{
  resolve,currentUser,viewerUsers=[],confirmRestricted=async()=>false
}={}) {
  const refs=journalLinksInItem(item);
  const chunks=[];
  const seenPages=new Set();
  let skipped=0;
  for(const ref of refs) {
    let doc;
    try {doc=await resolve(ref);} catch(_error) {doc=null;}
    if(!["JournalEntry","JournalEntryPage"].includes(doc?.documentName)) {skipped++;continue;}
    if(!canObserve(doc,currentUser)) {skipped++;continue;}
    const pages=doc.documentName==="JournalEntry"
      ? [...(doc.pages?.contents||[])].sort((a,b)=>(a.sort||0)-(b.sort||0)) : [doc];
    for(const page of pages) {
      if(!canObserve(page,currentUser)) {skipped++;continue;}
      const content=readPage(page);
      if(!content)continue; // Only text pages have text to copy.
      const id=page.uuid||ref+"."+page.id;
      if(seenPages.has(id))continue;
      seenPages.add(id);
      const restricted=viewerUsers.some(user=>!canObserve(doc,user)||!canObserve(page,user));
      const label=doc.documentName==="JournalEntry"?doc.name:(doc.parent?.name||doc.name);
      const heading=(refs.length>1?label+(pages.length>1?" / ":"\n"):"")
        +(pages.length>1?page.name+"\n":"");
      chunks.push({text:heading+content,restricted});
    }
  }
  const restrictedCount=chunks.filter(part=>part.restricted).length;
  const approved=restrictedCount>0 && !!currentUser?.isGM
    && !!(await confirmRestricted(restrictedCount));
  if(!approved)skipped+=restrictedCount;
  const accepted=chunks.filter(part=>!part.restricted||approved);
  return {text:accepted.map(part=>part.text).join("\n\n"),links:refs.length,
    imported:accepted.length,skipped};
}
