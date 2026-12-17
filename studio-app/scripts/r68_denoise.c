/* R68 offline CPU core. Double precision, 1/256 luma grid. No global state.
   One call consumes a read-only haloed tile and writes only its core. */
#include <math.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#ifdef _WIN32
#define API __declspec(dllexport)
#else
#define API
#endif
#define PAD 16
static inline int lo(int x,int y){return x<y?x:y;}
static inline int hi(int x,int y){return x>y?x:y;}
static inline double sat(double x){return x<0?0:x>1?1:x;}
static inline double sq(double x){return x*x;}
typedef int (*poll_fn)(void);

/* Sum of a replicated-border box. All accumulations here are dyadic and
   exact in double. Shift products are replicated AFTER multiplication. */
static void box(const double *restrict a, double *restrict b, int s,int w,int h,int r){
    double line[640]={0};
    for(int y=0;y<h;y++){
        const double *add=a+lo(h-1,y+r)*s, *sub=a+hi(0,y-r-1)*s;
        if(y==0){
            for(int j=-r;j<=r;j++)for(int x=0;x<w;x++)line[x]+=a[lo(h-1,hi(0,j))*s+x];
        }else for(int x=0;x<w;x++)line[x]+=add[x]-sub[x];
        double sum=0;
        for(int j=-r;j<=r;j++)sum+=line[lo(w-1,hi(0,j))];
        for(int x=0;x<w;x++){
            b[y*s+x]=sum;
            sum+=line[lo(w-1,x+r+1)]-line[hi(0,x-r)];
        }
    }
}

/* Cyclic Jacobi eigensystem, retaining the first row of the projection
   onto R65's selected signal space. Columns stored contiguously. */
static void project(const double *y,int s,const int shift[8],double *dst){
    double v[8][36],g[8][8],u[8][8]={0},mean=0;
    for(int k=0;k<8;k++){
        u[k][k]=1;
        for(int r=0;r<6;r++)for(int c=0;c<6;c++){
            double z=y[shift[k]+r*s+c];
            v[k][6*r+c]=z; mean+=z;
        }
    }
    mean/=288.;
    for(int i=0;i<8;i++){
        for(int p=0;p<36;p++)v[i][p]-=mean;
        for(int j=0;j<=i;j++){
            double t[4]={0};
            for(int p=0;p<36;p+=4)for(int k=0;k<4;k++)t[k]+=v[i][p+k]*v[j][p+k];
            g[i][j]=g[j][i]=(t[0]+t[1])+(t[2]+t[3]);
        }
    }
    double trace=0;
    for(int i=0;i<8;i++)trace+=g[i][i];
    const double eps=1e-15*trace;
    for(int pass=0;pass<16;pass++){
        int changed=0;
        for(int p=0;p<7;p++)for(int q=p+1;q<8;q++){
            double b=g[p][q];
            if(fabs(b)<=eps)continue;
            changed=1;
            double d=(g[q][q]-g[p][p])*.5;
            double t=b/(d+copysign(sqrt(d*d+b*b),d));
            double c=1./sqrt(1+t*t),sn=t*c;
            double pp=g[p][p]-t*b,qq=g[q][q]+t*b;
            for(int k=0;k<8;k++){
                double x=g[p][k],z=g[q][k],a=u[p][k],e=u[q][k];
                g[p][k]=c*x-sn*z; g[q][k]=sn*x+c*z;
                u[p][k]=c*a-sn*e; u[q][k]=sn*a+c*e;
            }
            for(int k=0;k<8;k++){g[k][p]=g[p][k];g[k][q]=g[q][k];}
            g[p][p]=pp;g[q][q]=qq;g[p][q]=g[q][p]=0;
        }
        if(!changed)break;
    }
    double powers[8],weight[8]={0};
    for(int i=0;i<8;i++){
        int j=i;
        while(j>0 && powers[j-1]>g[i][i]){powers[j]=powers[j-1];j--;}
        powers[j]=g[i][i];
    }
    double edge=fmax(1e-9,(powers[2]+powers[3]+powers[4])/108.*sq(6+sqrt(8.)));
    for(int k=0;k<8;k++)if(g[k][k]>edge)
        for(int j=0;j<8;j++)weight[j]+=u[k][0]*u[k][j];
    for(int p=0;p<36;p++){
        double pred=0;
        for(int j=0;j<8;j++)pred+=weight[j]*v[j][p];
        dst[(p/6)*s+p%6]+=(pred+mean-y[(p/6)*s+p%6])*.25;
    }
}

/* Evaluate 13 horizontal displacements together (padded to 16 lanes).
   Only keep seven neighbors. Equal SSD retains row-major shift order. */
static void match(const double *y,int s,double *dst){
    double best[7]={INFINITY,INFINITY,INFINITY,INFINITY,INFINITY,INFINITY,INFINITY};
    int offsets[8]={0};
    for(int dy=-6;dy<=6;dy++){
        double cost[16]={0};
        for(int r=0;r<6;r++)for(int j=0;j<6;j++){
            const double *p=y+r*s+j;
            for(int i=0;i<16;i++)cost[i]+=sq(*p-p[dy*s-6+i]);
        }
        for(int i=0;i<13;i++){
            double v=cost[i];
            if(v>=best[6] || (dy==0 && i==6))continue;
            int k=6;
            while(k && v<best[k-1]){best[k]=best[k-1];offsets[k+1]=offsets[k];k--;}
            best[k]=v;offsets[k+1]=dy*s+i-6;
        }
    }
    if(best[6])project(y,s,offsets,dst);
}

/* 25-way median by SIMD compare/exchange across independent columns.
   A 1/256 sample is exact in float. No rounding at the median. */
static void median_residual(const double *y,double *d,int w,int h,int s){
    for(int r=0;r<h;r++)for(int x=0;x<w;x+=8){
        int i=r*s+x;
        float a[25][8];
        for(int j=0;j<25;j++)for(int k=0;k<8;k++)a[j][k]=y[i+(j/5-2)*s+j%5-2+k];
        for(int pass=0;pass<25;pass++)for(int j=pass%2;j<24;j+=2)
            for(int k=0;k<8;k++){
                float u=a[j][k],v=a[j+1][k];
                a[j][k]=u<v?u:v;a[j+1][k]=u<v?v:u;
            }
        for(int k=0;k<8;k++)d[i+k]=y[i+k]-a[12][k];
    }
}
static int repair(const double *y,const double *d,int x,int r,int w,int h,int s){
    int i=r*s+x;
    double sign=d[i]>0?1:-1, med=y[i]-d[i],cut=fabs(d[i])*.5;
    for(int a=-1;a<=1;a++)for(int b=-1;b<=1;b++)if(a||b){
        int t=a*s+b;
        if((y[i+t]-med)*sign>=cut || ((y[i+2*t]-med)*sign>cut && (y[i+3*t]-med)*sign>cut))return 0;
    }
    double sum=0;int n=0;
    for(int a=-5;a<=5;a++)for(int b=-5;b<=5;b++){
        double v=fabs(d[lo(h-1,hi(0,r+a))*s+lo(w-1,hi(0,x+b))]);
        n+=v>10;sum+=v;
    }
    if(n>12 || fabs(d[i])<=6*sum/121)return 0;
    for(int a=hi(0,r-9);a<=lo(h-1,r+9);a++)for(int b=hi(0,x-9);b<=lo(w-1,x+9);b++)
        if(d[a*s+b]*sign< -20)return 1;
    return 0;
}

static inline void put(const uint8_t *in,uint8_t *out,int channels,double delta){
    int add=(int)nearbyint(delta);
    if(channels==4)out[3]=in[3];
    add=lo(255-hi(in[0],hi(in[1],in[2])),hi(-lo(in[0],lo(in[1],in[2])),add));
    for(int j=0;j<3;j++)out[j]=in[j]+add;
}

#define ALL for(int r=0;r<h;r++)for(int x=0,i=r*s;x<w;x++,i++)
#define CORE for(int r=t;r<b;r++)for(int x=l,i=r*s+l;x<right;x++,i++)
#define CHECK() do{if(stop && stop()){free(mem);return 1;}}while(0)
#define BOX(a,b,r) box(a,b,s,w,h,r)
#define PLANE(k) (mem+((k)*length+PAD*s+PAD))
/* src/dst share byte stride. Phase is relative to the expanded tile.
   The output is private until all calls return success. */
API int r68(const uint8_t *src,uint8_t *dst,int pitch,int channels,int w,int h,
            int l,int t,int right,int b,int oy,int ox,double amount,poll_fn stop,double *cache){
    if(w<1||w>560||h<1||h>560||l<0||t<0||right>w||b>h||right<=l||b<=t||
       (channels!=3 && channels!=4)||pitch<w*channels||!src||(!dst&&!cache))return -1;
    int s=(w+2*PAD+7)&~7, length=s*(h+2*PAD);
    double *mem=calloc(11*length,sizeof(double));
    if(!mem)return -2;
    double *y=PLANE(0),*a=PLANE(1),*z=PLANE(2),*m=PLANE(3),*v=PLANE(4),
           *p=PLANE(5),*e=PLANE(6),*f=PLANE(7),*g=PLANE(8),*u=PLANE(9),*low=PLANE(10);
    for(int r=-PAD;r<h+PAD;r++)for(int x=-PAD;x<w+PAD;x++){
        const uint8_t *px=src+(size_t)lo(h-1,hi(0,r))*pitch+lo(w-1,hi(0,x))*channels;
        y[r*s+x]=channels==4&&px[3]!=255?0:nearbyint(256*(.2126*px[0]+.7152*px[1]+.0722*px[2]))/256;
    }
    CHECK();
    // Ring noise estimate, followed by the local structure and repeat gates.
    ALL {a[i]=fabs(y[i-2]-y[i+2])+fabs(y[i-2*s]-y[i+2*s]);z[i]=sq(y[i]);}
    BOX(a,m,9); BOX(a,v,5); BOX(y,e,2); BOX(z,f,2);
    ALL {
        double sigma=(m[i]-v[i])*(sqrt(3.141592653589793)/2/240)*.5;
        p[i]=sat(((f[i]-sq(e[i])/25)/24/fmax(1e-10,sq(sigma))-1.25)/.75);
    }
    BOX(y,m,4); BOX(z,v,4);
    ALL v[i]=fmax(0,81*v[i]-sq(m[i]));
    const int lag[]={4,4*s,4*s+4,4*s-4,2*s-2,2*s+2,3*s-3,3*s+3};
    for(int k=0;k<8;k++){
        CHECK();
        int d=lag[k];
        ALL {a[i]=y[i]*y[i+d];z[i]=sq(y[i+d]);}
        BOX(a,e,4); BOX(y+d,f,4); BOX(z,g,4);
        CORE {
            double cov=81*e[i]-m[i]*f[i];
            if(cov>0 && p[i]<1){
                double var=fmax(0,81*g[i]-sq(f[i]));
                double q=v[i]*var;
                if(sq(cov)>.25*q)p[i]=fmax(p[i],sat((cov/sqrt(fmax(q,1e-12))-.5)/.25));
            }
        }
    }
    // Descending references reproduce R65's ascending within-patch addition order.
    // Zero-protection pixels need no projection, even on image borders.
    int ry=b-1-(b-1+oy)%3,rx=right-1-(right-1+ox)%3;
    for(int r=ry;r>=t-5;r-=3){
        CHECK();
        for(int x=rx;x>=l-5;x-=3){
            int use=0;
            for(int j=hi(t,r);j<lo(b,r+6)&&!use;j++)
                for(int k=hi(l,x);k<lo(right,x+6);k++)if(p[j*s+k]>0){use=1;break;}
            if(use)match(y+r*s+x,s,low+r*s+x);
        }
    }
    // Weak band-pass texture guard.
    ALL z[i]=sq(y[i]);
    BOX(y,m,8); BOX(z,v,8);
    CORE v[i]=fmax(v[i]-sq(m[i])/289,289);
    for(int d=1;d<=3;d++){
        CHECK();
        ALL a[i]=sq(y[i]-y[i+d])+sq(y[i]-y[i-d])+sq(y[i]-y[i+d*s])+sq(y[i]-y[i-d*s]);
        double *out=d==1?e:d==2?f:g;
        BOX(a,out,8);
        CORE out[i]=1-out[i]/(8*v[i]);
    }
    ALL {
        const double *q=y+i;
        a[i]=sq((q[-s-1]-2*q[-s]+q[-s+1])-2*(q[-1]-2*q[0]+q[1])+(q[s-1]-2*q[s]+q[s+1]));
    }
    BOX(a,z,8); BOX(y,m,3);
    CORE e[i]=sat((v[i]/289-4)/5)*sat((e[i]-.2)/.12)*sat(-f[i]/.08)*sat((f[i]+.4)/.15)*
              sat((.04-g[i])/.08)*sat((.4-z[i]/(36*v[i]))/.2);
    CHECK();
    median_residual(y,u,w,h,s);
    if(channels==4){
        ALL z[i]=src[(size_t)r*pitch+4*x+3]!=255;
        BOX(z,a,11);
    }
    CHECK();
    CORE {
        double flat=m[i]/49-y[i];
        double base=flat+p[i]*(low[i]-flat), gain=1-.85*e[i];
        if(channels==4 && a[i])base=0;
        else if(fabs(u[i])>20 && repair(y,u,x,r,w,h,s)){base=-u[i];gain=-1;}
        size_t pos=(size_t)r*pitch+x*channels;
        if(cache){cache[2*(pos/channels)]=base;cache[2*(pos/channels)+1]=gain;continue;}
        double delta=gain<0?fmin(2*amount,1)*base:amount*base*gain;
        put(src+pos,dst+pos,channels,delta);
    }
    free(mem);return 0;
}

API void r68_slider(const uint8_t *src,uint8_t *dst,const double *cache,int count,int channels,double amount){
    for(int i=0;i<count;i++){
        double base=cache[2*i],gain=cache[2*i+1];
        double delta=gain<0?fmin(2*amount,1)*base:amount*base*gain;
        put(src+i*channels,dst+i*channels,channels,delta);
    }
}

