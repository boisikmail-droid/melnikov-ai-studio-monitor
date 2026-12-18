import fs from 'node:fs'
import {chromium} from 'playwright'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const teal='#48dfc6',mint='#a4f6e5',deep='#1ea897',white='#eff6fa'
const four=(x,y,start,draw)=>[0,1,2,3].map(i=>'<g transform="rotate('+(start+i*90)+' '+x+' '+y+')">'+draw(i)+'</g>').join('')
const path=(d,c=teal)=>'<path fill="'+c+'" d="'+d+'"/>'
const line=(d,w,c=teal)=>'<path fill="none" stroke="'+c+'" stroke-linecap="round" stroke-linejoin="round" stroke-width="'+w+'" d="'+d+'"/>'
const dot=(x,y,r,c=teal)=>'<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+c+'"/>'
const marks=[
 four(60,41,45,i=>path('M56 33V2L70 -2V21L62 33Z',i%2?teal:mint))+dot(60,41,5.5,white)+line('M36 110L45 78L60 97L75 78L84 110',9,white),
 four(60,60,32,i=>path('M56 51V9L83 0L83 27L64 51Z',[mint,teal,'#2cbdaa',teal][i])+path('M56 9L83 27L83 0Z',i===0?teal:deep))+dot(60,60,6,white),
 line('M47 85L40 103H80L73 85M22 103H98',4.5,white)+line('M56 103V94Q60 88 64 94V103',4,white)+four(60,46,45,()=>line('M60 46V-1H72V27H60M61 8H71M61 18H71',3.7))+dot(60,46,6,white),
 '<circle cx="60" cy="60" r="52" stroke="'+teal+'" stroke-width="6" fill="none"/>'+path('M37 97L49 74L60 84L71 74L83 97L74 102L68 90L60 98L52 90L46 102Z',white)+four(60,49,45,i=>path('M56 42V19L67 17V33L61 42Z',i%2?mint:teal))+dot(60,49,4.2,white)
]
const titles=['Монограмма М','Вращение','Чертёж','Эмблема']
const svg=(i,light=false)=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" role="img" aria-label="Melnikov AI Studio Monitor">'+(light?marks[i].replaceAll(white,'#112533').replaceAll(mint,'#08786f').replaceAll(teal,'#099f90').replaceAll(deep,'#065952'):marks[i])+'</svg>'
const logo=(i,size,light=false)=>'<div style="width:'+size+'px;height:'+size+'px">'+svg(i,light)+'</div>'
const lock=i=>'<div class="lock">'+logo(i,39)+'<div><strong>Melnikov</strong><small>AI Studio Monitor</small></div></div>'
const html=`<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;background:#0c1016;color:#edf2f8;font:16px "Segoe UI",sans-serif;padding:32px 38px;width:1080px}header,.row,.lock,footer{display:flex;align-items:center}header,footer,.row{justify-content:space-between}header{margin-bottom:26px}header b{font-size:25px;letter-spacing:-.7px}header span{font-size:13px;color:#90a0b0;letter-spacing:1.6px}main{display:grid;grid-template-columns:1fr 1fr;gap:18px}article{background:#121922;border:1px solid #26323e;border-radius:16px;padding:20px 24px}h2{font-size:17px;font-weight:600;margin:0}em{font:600 14px Consolas;color:#48dfc6;margin-right:13px}.big{height:196px;display:grid;place-items:center}footer{border-top:1px solid #293440;padding-top:18px}.lock{gap:9px}strong{font-size:20px;letter-spacing:-.7px;line-height:1.15}small{display:block;color:#a5b8c8;font-size:11px;letter-spacing:.6px;font-weight:500}.icons{display:flex;align-items:center;gap:12px}.light{background:#edf4f6;padding:6px;border-radius:9px}svg{display:block;width:100%;height:100%}</style><header><b>Melnikov AI Studio Monitor</b><span>ВАРИАНТЫ ЗНАКА　 /　 01 — 04</span></header><main>`+marks.map((_,i)=>'<article><h2><em>0'+(i+1)+'</em>'+titles[i]+'</h2><div class="big">'+logo(i,168)+'</div><footer>'+lock(i)+'<div class="icons">'+logo(i,16)+logo(i,24)+'<div class="light">'+logo(i,32,true)+'</div></div></footer></article>').join('')+'</main>'
marks.forEach((m,i)=>{for(const light of [false,true])fs.writeFileSync('melnikov-0'+(i+1)+(light?'-light':'')+'.svg',svg(i,light))})
const browser=await chromium.launch({channel:'msedge'})
try{const page=await browser.newPage({viewport:{width:1080,height:720}});await page.setContent(html);await page.screenshot({path:'concepts.png',fullPage:true})}finally{await browser.close()}


