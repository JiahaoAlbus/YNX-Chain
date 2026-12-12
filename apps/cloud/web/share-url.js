export function cloudShareURL(location,token){
 if(typeof token!=='string'||!/^share_[0-9a-f]{24}$/.test(token))throw Error('Invalid original share capability');
 const path=location.pathname.endsWith('/index.html')?location.pathname.slice(0,-'index.html'.length):location.pathname;
 const url=new URL(path,location.origin);
 if(url.origin!==location.origin||!url.pathname.endsWith('/'))throw Error('Cloud share page unavailable');
 url.searchParams.set('share',token);return url.href;
}
