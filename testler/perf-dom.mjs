import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {reconcileGroupCards} from '../extension/core.js';

const input=JSON.parse(readFileSync(0,'utf8'));
class Node {
  constructor(kind){this.kind=kind;this.children=[];this.dataset={};this.parent=null;}
  append(...nodes){for(const node of nodes)this.insertBefore(node,null);}
  insertBefore(node,before){
    if(node.parent){const old=node.parent.children.indexOf(node);node.parent.children.splice(old,1);}
    const index=before?this.children.indexOf(before):this.children.length;
    this.children.splice(index,0,node);node.parent=this;
  }
  remove(){if(this.parent)this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}
  replaceWith(node){this.parent.insertBefore(node,this);this.remove();}
}
const make=(kind,...children)=>{const node=new Node(kind);node.append(...children);return node;};
const root=make('root');
const started=performance.now();
reconcileGroupCards(root,input.groups.slice(0,30),new Set(),group=>{
  const card=make('article',make('checkbox'),make('header',make('title'),make('meta'),make('actions')));
  card.dataset.groupId=group.id;
  const tabs=make('ul');
  for(const tab of (input.docs[group.id]?.sekmeler||[]).slice(0,50)){
    tabs.append(make('li',make('number'),make('favicon'),make('info',make('anchor'),
      make('address'),make('date')),make('tools')));
  }
  if(group.sekme_sayisi>50)tabs.append(make('more-button'));
  card.append(tabs);
  return card;
});
const ms=performance.now()-started;
const count=node=>1+node.children.reduce((n,child)=>n+count(child),0);
process.stdout.write(JSON.stringify({cards:root.children.length,nodes:count(root),ms,
  rendered_tabs:input.groups.slice(0,30).reduce((n,g)=>n+Math.min(50,g.sekme_sayisi),0),
  all_groups:input.groups.length}));
