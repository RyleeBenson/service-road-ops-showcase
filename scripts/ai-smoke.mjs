import fs from "node:fs";
const key = fs.readFileSync(new URL("../.secrets/ai.key", import.meta.url),"utf8").trim();
const host = "https://example-ai.services.ai.azure.com";
async function claude(dep){
  const r = await fetch(`${host}/anthropic/v1/messages`,{method:"POST",headers:{"content-type":"application/json","x-api-key":key,"anthropic-version":"2023-06-01"},body:JSON.stringify({model:dep,max_tokens:30,messages:[{role:"user",content:"Reply with exactly: ok"}]})});
  const t = await r.text(); console.log(dep, r.status, t.slice(0,160));
}
async function terra(){
  const r = await fetch(`https://example-ai.openai.azure.com/openai/v1/responses`,{method:"POST",headers:{"content-type":"application/json","api-key":key},body:JSON.stringify({model:"sr-terra",input:"Reply with exactly: ok",max_output_tokens:30})});
  const t = await r.text(); console.log("sr-terra", r.status, t.slice(0,160));
}
await claude("sr-haiku"); await claude("sr-opus"); await terra();
