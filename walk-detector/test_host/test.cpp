#include "../src/presence.h"
#include <cstdio>
#include <cstdlib>
#define CHECK(x) do{ if(!(x)){printf("FAIL line %d: %s\n",__LINE__,#x);exit(1);} }while(0)
using S=WalkState; using E=WalkEvent;
static E see(Presence&p,uint32_t t){E e=E::None;for(int i=0;i<3;i++){E x=p.seen(t+i*5000);if(x!=E::None)e=x;}return e;}
int main(){
 { Presence p(180000,3,30000,600000); p.reset(0); CHECK(see(p,1000)==E::None); CHECK(p.state()==S::Home);
   CHECK(p.tick(190000)==E::None); CHECK(p.tick(191000)==E::Left); CHECK(p.tick(300000)==E::None);
   CHECK(p.seen(400000)==E::None); CHECK(p.state()==S::Walking); /* 単発では帰宅にしない */
   CHECK(p.seen(500000)==E::None); CHECK(p.seen(505000)==E::None); CHECK(p.seen(510000)==E::Returned); }
 { Presence p(180000,3,30000,600000); p.reset(0); CHECK(p.tick(180000)==E::None); CHECK(p.state()==S::Walking); } // 起動時は通知しない
 { Presence p(180000,3,30000,600000); p.reset(0); see(p,0); CHECK(p.toggle(15000)==E::Left); // 家で手動出発
   CHECK(see(p,20000)==E::None); CHECK(p.state()==S::Walking); CHECK(p.tick(300000)==E::None); CHECK(see(p,400000)==E::Returned); }
 { Presence p(180000,3,30000,600000); p.reset(0); see(p,0); CHECK(p.tick(200000)==E::Left); CHECK(p.toggle(200000)==E::Returned); // 手動帰宅
   CHECK(p.tick(900000)==E::None); CHECK(see(p,1000000)==E::None); CHECK(p.tick(1200000)==E::Left); }
 { Presence p(180000,3,30000,600000); p.reset(0); see(p,0); CHECK(p.toggle(15000)==E::Left); // 手動出発のまま出かけない
   for(uint32_t t=20000;t<610000;t+=20000){ CHECK(p.seen(t)==E::None); CHECK(p.tick(t)==E::None); CHECK(p.state()==S::Walking); }
   CHECK(see(p,620000)==E::Returned); CHECK(p.state()==S::Home); CHECK(p.tick(820000)==E::Left); } // 次の本当の出発に気づく
 { uint32_t b=0xFFFFFFFFu-5000; Presence p(180000,3,30000,600000); p.reset(b); see(p,b); CHECK(p.state()==S::Home); // millis桁あふれ
   CHECK(p.tick(b+100000)==E::None); CHECK(p.tick(b+200000)==E::Left); }
 puts("ok");
}
