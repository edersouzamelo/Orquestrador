'use strict';
// Temporary staged proof. No data/SQL input or LLM, no call outside production
// scope. Requires a short-lived, high-entropy proof token via POST form body.
const {createProbeHandler}=require('../server/private-pg/vercel-probe.cjs');
const page='<!doctype html><meta charset="utf-8"><title>OrqArq | Prova isolada</title><h1>Prova privada de conexão</h1><form method="post" action="/api/orq-private-probe" autocomplete="off"><label>Token de prova <input name="token" type="password" required autocomplete="off" maxlength="128"></label><button type="submit">Executar prova sem IA</button></form>';
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
 let config;try{if(process.env.VERCEL_ENV!=='production'||!process.env.ORQ_PRIVATE_PROBE_CONFIG)throw Error('OFF');config=JSON.parse(process.env.ORQ_PRIVATE_PROBE_CONFIG);if(!config||typeof config!=='object'||Array.isArray(config)||config.ORQ_PRIVATE_PROBE_ENABLED!=='yes'||!Number.isFinite(config.EXPIRES_AT)||Date.now()>=config.EXPIRES_AT)throw Error('OFF');}catch{res.statusCode=404;return res.end();}
 const env={...config,VERCEL_ENV:process.env.VERCEL_ENV};
 if(req.method==='GET'){res.statusCode=200;res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(page);}
 let token;try{if(req.method==='POST'&&String(req.headers?.['content-type']??'').startsWith('application/x-www-form-urlencoded')){if(typeof req.body==='string'&&req.body.length<=256){const params=new URLSearchParams(req.body);if(params.size===1)token=params.get('token');}else if(req.body&&typeof req.body==='object'&&Object.keys(req.body).length===1)token=req.body.token;}}catch{}
 const auth=typeof token==='string'&&/^[A-Za-z0-9_-]{43,128}$/.test(token)?`Bearer ${token}`:'';
 return createProbeHandler({env})({method:req.method,headers:{authorization:auth}},res);
};
