import {NextRequest,NextResponse} from 'next/server';
import {isAllowedBackendGet,isAllowedBackendMutation,isSameOrigin,isSlowAiRoute} from '../../../../lib/backend-routes';
// AI routes wait for n8n + Groq (and a possible Render cold start).
export const maxDuration = 60;
async function proxy(req:NextRequest,context:{params:Promise<{path:string[]}>}){
 const {path}=await context.params;const route=path.join('/');
 if(req.method==='GET'?!isAllowedBackendGet(path):!isAllowedBackendMutation(req.method,path))return NextResponse.json({error:'Endpoint không được phép qua frontend.'},{status:404});
 if(req.method!=='GET'&&!isSameOrigin(req.headers.get('origin'),req.headers.get('host')))return NextResponse.json({error:'Origin không hợp lệ.'},{status:403});
 try{const r=await fetch(`${process.env.BACKEND_URL||'http://127.0.0.1:3001'}/api/${route}${req.nextUrl.search}`,{method:req.method,headers:{'content-type':'application/json',...(process.env.API_TOKEN?{authorization:'Bearer '+process.env.API_TOKEN}:{})},...(req.method!=='GET'?{body:await req.text()}:{}),cache:'no-store',signal:AbortSignal.timeout(isSlowAiRoute(path)?55000:10000),redirect:'error'});
  return new NextResponse(await r.text(),{status:r.status,headers:{'content-type':'application/json','cache-control':'no-store'}});
 }catch{return NextResponse.json({error:'Không kết nối được backend.'},{status:503});}
}
export const GET=proxy;export const POST=proxy;export const PATCH=proxy;export const DELETE=proxy;
