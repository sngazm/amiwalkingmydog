#include "../src/presence.h"
#include "../src/successor.h"
#include <cstdio>
#include <cstdlib>
#include <random>
#include <vector>
#include <string>
#define CHECK(x) do{ if(!(x)){printf("FAIL line %d: %s\n",__LINE__,#x);exit(1);} }while(0)
constexpr uint32_t SEC=1000, MIN=60*SEC;
// main.cpp の onSighting と同じ順で動かす。5秒ごとの受信を確率pで拾い、実測に近い毎分約8.5回にする。
struct Sim {
  std::mt19937 g; Successor s; Presence p{300000,3,30000,600000}; std::string mac="A"; uint32_t t; int left=0,returned=0,changed=0; uint32_t returnedAt=0,leftAt=0; bool hold=true;
  Sim(int seed,uint32_t start=0):g(seed),t(start){ s.begin(t); p.reset(t); }
  void hear(const std::string&m,int rssi){
    if(mac!=m){ if(!s.other(t,m.c_str(),rssi)) return; changed++; mac=m; }
    s.registered(t); ev(p.seen(t)); }
  void ev(WalkEvent e){ if(e==WalkEvent::Left){left++;leftAt=t;} if(e==WalkEvent::Returned){returned++;returnedAt=t;} }
  struct Src{std::string m;int rssi;double p;};
  void run(uint32_t ms,std::vector<Src> src){
    for(uint32_t end=t+ms;(int32_t)(end-t)>0;t+=5*SEC){
      for(auto&x:src) if(std::uniform_real_distribution<>(0,1)(g)<x.p) hear(x.m,x.rssi+(int)(g()%17)-8);
      ev(p.tick(t,hold&&s.pending(t))); } }
};
// 番号が15分ごとに変わるTile。offは最初に変わるまでの時間。
static void rotating(Sim&s,uint32_t ms,uint32_t off,int&n,int rssi=-60){
  while(ms){ uint32_t d=ms<off?ms:off; s.run(d,{{"R"+std::to_string(n),rssi,.7}}); ms-=d; off-=d; if(!off){off=15*MIN;n++;} } }
int main(){
  const int N=1000;
  for(int i=0;i<N;i++){ // 15分ごとに変わりながら、家に10時間→散歩→帰宅
    Sim s(i,i%2?0xFFFFFFFFu-200*MIN:0); s.mac="R0"; int n=0; rotating(s,600*MIN,(1+i%15)*MIN,n);
    CHECK(s.left==0&&s.p.state()==WalkState::Home&&s.changed>=39);
    s.run(40*MIN,{}); CHECK(s.left==1); uint32_t back=s.t; n++; rotating(s,60*MIN,(1+i%15)*MIN,n);
    CHECK(s.returned==1&&s.left==1); CHECK(s.returnedAt-back<=5*MIN); }
  for(int i=0;i<N;i++){ // 家に別のTileがずっとある: 散歩に出ても乗り換えない
    Sim s(i); s.run(30*MIN,{{"A",-60,.7},{"C",-55,.7}}); s.run(60*MIN,{{"C",-55,.7}});
    CHECK(s.mac=="A"&&s.left==1&&s.changed==0); s.run(5*MIN,{{"A",-60,.7},{"C",-55,.7}}); CHECK(s.returned==1); }
  for(int i=0;i<N;i++){ // 散歩に出たあと、弱い電波のTileが近くに来る / 40秒だけ通りかかる
    Sim s(i); s.run(30*MIN,{{"A",-60,.7}}); s.run(MIN,{}); s.run(40*MIN,{{"D",-88,.7}}); s.run(40*SEC,{{"E",-55,.7}}); s.run(5*MIN,{});
    CHECK(s.mac=="A"&&s.left==1&&s.returned==0); }
  for(int i=0;i<N;i++){ // 来客のTileで帰宅と間違えても、来客が帰れば外に戻り、犬の帰宅も分かる
    Sim s(i); s.run(30*MIN,{{"A",-60,.7}}); s.run(20*MIN,{}); s.run(10*MIN,{{"F",-55,.7}}); CHECK(s.returned==1);
    s.run(20*MIN,{}); CHECK(s.p.state()==WalkState::Walking); s.run(5*MIN,{{"B",-60,.7}}); CHECK(s.p.state()==WalkState::Home); }
  int before=0,after=0;
  for(int i=0;i<2*N;i++){ // 番号が変わる前後に受信が空く (古い番号3分50秒の空白→新しい番号が届き始める)。前の版は出発と間違える
    bool v8=i%2; Sim s(i/2,i%4<2?0xFFFFFFFFu-31*MIN:0); s.hold=!v8; s.run(30*MIN,{{"A",-60,.7}});
    s.run(230*SEC,{}); s.run(10*MIN,{{"B",-60,.4}}); (v8?before:after)+=s.left; CHECK(s.mac=="B"&&s.p.state()==WalkState::Home); }
  CHECK(before>N/2&&after<N/20); // 新しい番号を5分までに2回受信できなければ、今の版でも防げない
  uint32_t worst=0;
  for(int i=0;i<N;i++){ // 番号が変わった直後 (乗り換える前) に本当に出発する。新しい番号の最後の受信から5分以内に出発と分かる
    Sim s(i); s.run(30*MIN,{{"A",-60,.7}}); s.run((i%12)*5*SEC,{{"B",-60,.7}}); uint32_t out=s.t; s.run(20*MIN,{});
    CHECK(s.left==1); uint32_t d=s.leftAt-out; if(d>worst)worst=d; CHECK(d<=5*MIN); }
  for(int i=0;i<N;i++){ // ふつうの出発は、番号が消えた直後でも、近所の弱いTileがあっても遅れない
    Sim a(i),b(i); for(Sim*s:{&a,&b}){ s->hold=s==&a; s->run(30*MIN,{{"A",-60,.7}}); s->run(20*MIN,{{"D",-95,.5}}); CHECK(s->left==1);} CHECK(a.leftAt==b.leftAt); }
  uint32_t delay=0;
  for(int i=0;i<N;i++){ // 出発した直後に、強い別のTileが40秒通りかかる。待つのは最後の受信から2分まで
    Sim s(i); s.run(30*MIN,{{"A",-60,.7}}); uint32_t out=s.t; s.run((i%49)*5*SEC,{}); s.run(40*SEC,{{"E",-55,.7}}); s.run(20*MIN,{});
    CHECK(s.left==1); uint32_t d=s.leftAt-out; if(d>delay)delay=d; CHECK(d<=7*MIN); }
  printf("false left v8 %d v9 %d /%d, worst real %us, worst with passerby %us\n",before,after,N,worst/1000,delay/1000);
  puts("ok");
}
