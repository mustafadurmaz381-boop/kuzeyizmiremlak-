export async function onRequest({request,env}){
  const u=new URL(request.url);
  if(!['/api/listings','/api/health'].includes(u.pathname))return Response.json({error:'not_found'},{status:404});
  if(request.method!=='GET')return Response.json({error:'method_not_allowed'},{status:405});
  if(!env.KUZ_WORKER)return Response.json({error:'worker_binding_missing'},{status:503,headers:{'Cache-Control':'no-store'}});
  try{return await env.KUZ_WORKER.fetch(request);}
  catch{return Response.json({error:'worker_unavailable'},{status:503,headers:{'Cache-Control':'no-store'}});}
}
