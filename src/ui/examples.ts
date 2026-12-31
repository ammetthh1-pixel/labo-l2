import type { ErrorCode } from "../trace/trace";

export type Example = {
  id: string;
  title: string;
  code: string;
  /** Erreur d'exécution attendue (sert aux tests et au tutoriel). */
  expectedError?: ErrorCode;
};

export const EXAMPLES: Example[] = [
  {
    id: "liste",
    title: "Liste chaînée : créer et libérer",
    code: `#include <stdio.h>
#include <stdlib.h>

struct Node { int val; struct Node *next; };

struct Node *ajouter(struct Node *tete, int v) {
    struct Node *n = malloc(sizeof(struct Node));
    n->val = v;
    n->next = tete;
    return n;
}

int main() {
    struct Node *l = NULL;
    for (int i = 1; i <= 3; i++) l = ajouter(l, i);
    while (l != NULL) {
        struct Node *suivant = l->next;
        printf("%d ", l->val);
        free(l);
        l = suivant;
    }
    return 0;
}
`,
  },
  {
    id: "struct-typedef",
    title: "Structures : typedef, s.champ et &",
    code: `#include <stdio.h>

typedef struct {
    int x;
    int y;
} Point;

void avancer(Point *p, int *ordonnee) {
    p->x += 1;
    *ordonnee += 10;
}

int main() {
    Point a = {1, 2};
    avancer(&a, &a.y);
    printf("(%d, %d)\\n", a.x, a.y);
    return 0;
}
`,
  },
  {
    id: "tableau",
    title: "Tableaux : pile, tas et passage à une fonction",
    code: `#include <stdio.h>
#include <stdlib.h>
#define N 4

void remplir(int t[], int n) {
    for (int i = 0; i < n; i++) t[i] = i * i;
}

int main() {
    int a[N];
    int *b = malloc(N * sizeof(int));
    remplir(a, N);
    remplir(b, N);
    printf("%d %d\\n", a[N - 1], b[2]);
    free(b);
    return 0;
}
`,
  },
  {
    id: "erreur-limites",
    title: "Erreur : indice hors du tableau",
    expectedError: "OUT_OF_BOUNDS",
    code: `int main() {
    int t[3] = {1, 2, 3};
    int s = 0;
    for (int i = 0; i <= 3; i++) s += t[i];
    return s;
}
`,
  },
  {
    id: "pile-tableau",
    title: "Pile sur tableau",
    code: "#include <stdio.h>\n#define MAX 5\n\ntypedef struct {\n    int data[MAX];\n    int sommet;\n} Pile;\n\nvoid initPile(Pile *p) {\n    p->sommet = -1;\n}\n\nint estVide(Pile *p) {\n    return p->sommet == -1;\n}\n\nint estPleine(Pile *p) {\n    return p->sommet == MAX - 1;\n}\n\nvoid empiler(Pile *p, int val) {\n    if (estPleine(p)) {\n        printf(\"Pile pleine !\\n\");\n        return;\n    }\n    p->sommet++;\n    p->data[p->sommet] = val;\n}\n\nint depiler(Pile *p) {\n    if (estVide(p)) {\n        printf(\"Pile vide !\\n\");\n        return -1;\n    }\n    int val = p->data[p->sommet];\n    p->sommet--;\n    return val;\n}\n\nint main() {\n    Pile maPile;\n    Pile *p = &maPile;\n\n    initPile(p);\n    empiler(p, 10);\n    empiler(p, 20);\n    empiler(p, 30);\n\n    printf(\"Depile : %d\\n\", depiler(p));\n    printf(\"Depile : %d\\n\", depiler(p));\n    printf(\"Depile : %d\\n\", depiler(p));\n\n    return 0;\n}\n",
  },
  {
    id: "file-circulaire",
    title: "File circulaire sur tableau",
    code: "#include <stdio.h>\n#define MAX 5\n\ntypedef struct {\n    int data[MAX];\n    int debut;\n    int fin;\n    int nb;\n} File;\n\nvoid initFile(File *p) {\n    p->debut = 0;\n    p->fin = 0;\n    p->nb = 0;\n}\n\nint estVide(File *p) {\n    return p->nb == 0;\n}\n\nint estPleine(File *p) {\n    return p->nb == MAX;\n}\n\nvoid enfiler(File *p, int val) {\n    if (estPleine(p)) {\n        printf(\"File pleine !\\n\");\n        return;\n    }\n    p->data[p->fin] = val;\n    p->fin = (p->fin + 1) % MAX;\n    p->nb++;\n}\n\nint defiler(File *p) {\n    if (estVide(p)) {\n        printf(\"File vide !\\n\");\n        return -1;\n    }\n    int val = p->data[p->debut];\n    p->debut = (p->debut + 1) % MAX;\n    p->nb--;\n    return val;\n}\n\nint main() {\n    File maFile;\n    File *p = &maFile;\n\n    initFile(p);\n    enfiler(p, 10);\n    enfiler(p, 20);\n    enfiler(p, 30);\n\n    printf(\"Defile : %d\\n\", defiler(p));\n    printf(\"Defile : %d\\n\", defiler(p));\n\n    enfiler(p, 40);\n    enfiler(p, 50);\n    enfiler(p, 60);\n    enfiler(p, 70);\n\n    while (!estVide(p)) {\n        printf(\"Defile : %d\\n\", defiler(p));\n    }\n\n    return 0;\n}\n",
  },
  {
    id: "abr",
    title: "Arbre binaire de recherche",
    code: "#include <stdio.h>\n#include <stdlib.h>\n\ntypedef struct Noeud {\n    int val;\n    struct Noeud *gauche;\n    struct Noeud *droite;\n} Noeud;\n\nNoeud *inserer(Noeud *r, int v) {\n    if (r == NULL) {\n        Noeud *n = malloc(sizeof(Noeud));\n        n->val = v;\n        n->gauche = NULL;\n        n->droite = NULL;\n        return n;\n    }\n    if (v < r->val) r->gauche = inserer(r->gauche, v);\n    else r->droite = inserer(r->droite, v);\n    return r;\n}\n\nvoid infixe(Noeud *r) {\n    if (r == NULL) return;\n    infixe(r->gauche);\n    printf(\"%d \", r->val);\n    infixe(r->droite);\n}\n\nvoid liberer(Noeud *r) {\n    if (r == NULL) return;\n    liberer(r->gauche);\n    liberer(r->droite);\n    free(r);\n}\n\nint main() {\n    Noeud *racine = NULL;\n    int t[] = {50, 30, 70, 20, 40, 60};\n    for (int i = 0; i < 6; i++) racine = inserer(racine, t[i]);\n    infixe(racine);\n    liberer(racine);\n    return 0;\n}\n",
  },
  {
    id: "graphe-matrice",
    title: "Graphe : matrice d'adjacence",
    code: "#include <stdio.h>\n#define N 5\n\nvoid ajouterArete(int G[N][N], int a, int b) {\n    G[a][b] = 1;\n    G[b][a] = 1;\n}\n\nint main() {\n    int G[N][N] = {0};\n    ajouterArete(G, 0, 1);\n    ajouterArete(G, 0, 2);\n    ajouterArete(G, 1, 3);\n    ajouterArete(G, 2, 4);\n    ajouterArete(G, 3, 4);\n\n    int degre = 0;\n    for (int j = 0; j < N; j++) degre += G[0][j];\n    printf(\"Degre du sommet 0 : %d\\n\", degre);\n    return 0;\n}\n",
  },
  {
    id: "graphe-listes",
    title: "Graphe : listes d'adjacence",
    code: "#include <stdio.h>\n#include <stdlib.h>\n#define N 4\n\ntypedef struct Maillon {\n    int sommet;\n    struct Maillon *suivant;\n} Maillon;\n\nvoid ajouterArc(Maillon *adj[], int a, int b) {\n    Maillon *m = malloc(sizeof(Maillon));\n    m->sommet = b;\n    m->suivant = adj[a];\n    adj[a] = m;\n}\n\nint main() {\n    Maillon *adj[N] = {NULL};\n    ajouterArc(adj, 0, 1);\n    ajouterArc(adj, 0, 2);\n    ajouterArc(adj, 1, 3);\n    ajouterArc(adj, 2, 3);\n    ajouterArc(adj, 3, 0);\n\n    for (int i = 0; i < N; i++) {\n        while (adj[i] != NULL) {\n            Maillon *m = adj[i];\n            adj[i] = m->suivant;\n            free(m);\n        }\n    }\n    return 0;\n}\n",
  },
  {
    id: "dfs",
    title: "Parcours en profondeur (DFS)",
    code: "#include <stdio.h>\n#define N 6\n\nint G[N][N];\nint visite[N];\n\nvoid arete(int a, int b) {\n    G[a][b] = 1;\n    G[b][a] = 1;\n}\n\nvoid dfs(int s) {\n    visite[s] = 1;\n    printf(\"%d \", s);\n    for (int v = 0; v < N; v++) {\n        if (G[s][v] == 1 && !visite[v]) dfs(v);\n    }\n}\n\nint main() {\n    arete(0, 1);\n    arete(0, 2);\n    arete(1, 3);\n    arete(1, 4);\n    arete(2, 5);\n    dfs(0);\n    return 0;\n}\n",
  },
  {
    id: "bfs",
    title: "Parcours en largeur (BFS)",
    code: "#include <stdio.h>\n#define N 6\n\nint G[N][N];\nint visite[N];\nint file[N];\nint debut = 0;\nint fin = 0;\n\nvoid arete(int a, int b) {\n    G[a][b] = 1;\n    G[b][a] = 1;\n}\n\nvoid bfs(int depart) {\n    visite[depart] = 1;\n    file[fin++] = depart;\n    while (debut < fin) {\n        int s = file[debut++];\n        printf(\"%d \", s);\n        for (int v = 0; v < N; v++) {\n            if (G[s][v] == 1 && !visite[v]) {\n                visite[v] = 1;\n                file[fin++] = v;\n            }\n        }\n    }\n}\n\nint main() {\n    arete(0, 1);\n    arete(0, 2);\n    arete(1, 3);\n    arete(1, 4);\n    arete(2, 5);\n    bfs(0);\n    return 0;\n}\n",
  },
  {
    id: "saisie",
    title: "Saisie au clavier : scanf et moyenne",
    code: "#include <stdio.h>\n\nint main() {\n    char nom[20];\n    int n;\n    float note, somme = 0;\n\n    printf(\"Ton nom : \");\n    scanf(\"%s\", nom);\n    printf(\"Combien de notes ? \");\n    scanf(\"%d\", &n);\n    for (int i = 0; i < n; i++) {\n        printf(\"Note %d : \", i + 1);\n        scanf(\"%f\", &note);\n        somme += note;\n    }\n    if (n > 0) printf(\"%s, ta moyenne est %.2f\\n\", nom, somme / n);\n    return 0;\n}\n",
  },
  {
    id: "menu",
    title: "Menu avec switch",
    code: "#include <stdio.h>\n\nint main() {\n    int choix;\n    do {\n        printf(\"1) Carre  2) Racine  0) Quitter : \");\n        scanf(\"%d\", &choix);\n        switch (choix) {\n            case 1:\n                printf(\"Le carre de 7 est %d\\n\", 7 * 7);\n                break;\n            case 2:\n                printf(\"La racine de 2 est %.4f\\n\", 1.4142135);\n                break;\n            case 0:\n                printf(\"Au revoir !\\n\");\n                break;\n            default:\n                printf(\"Choix inconnu\\n\");\n        }\n    } while (choix != 0);\n    return 0;\n}\n",
  },
  {
    id: "chaines",
    title: "Chaînes de caractères modifiables",
    code: "#include <stdio.h>\n#include <string.h>\n\nint main() {\n    char mot[] = \"laboratoire\";\n    int n = strlen(mot);\n    for (int i = 0; i < n / 2; i++) {\n        char t = mot[i];\n        mot[i] = mot[n - 1 - i];\n        mot[n - 1 - i] = t;\n    }\n    printf(\"%s (%d lettres)\\n\", mot, n);\n    return 0;\n}\n",
  },
  {
    id: "struct-valeur",
    title: "Structures : passage et retour par valeur",
    code: "#include <stdio.h>\n\ntypedef struct {\n    int x;\n    int y;\n} Point;\n\nPoint creer(int x, int y) {\n    Point p = {x, y};\n    return p;\n}\n\nvoid sansEffet(Point p) {\n    p.x = 99;\n}\n\nint main() {\n    Point a = creer(1, 2);\n    Point b = a;\n    b.y = 50;\n    sansEffet(a);\n    printf(\"a = (%d, %d)  b = (%d, %d)\\n\", a.x, a.y, b.x, b.y);\n    return 0;\n}\n",
  },
  {
    id: "arithmetique",
    title: "Calcul sur les pointeurs",
    code: "#include <stdio.h>\n\nint main() {\n    int t[5] = {4, 8, 15, 16, 23};\n    int somme = 0;\n    for (int *p = t; p < t + 5; p++) {\n        somme += *p;\n    }\n    printf(\"somme = %d, t[2] = %d\\n\", somme, *(t + 2));\n    return 0;\n}\n",
  },
  {
    id: "tableau-struct",
    title: "Tableau de structures",
    code: "#include <stdio.h>\n#include <string.h>\n\ntypedef struct {\n    char nom[10];\n    float note;\n} Etudiant;\n\nint main() {\n    Etudiant classe[3] = {{\"Awa\", 14.5}, {\"Modou\", 11}, {\"Fatou\", 17}};\n    Etudiant meilleur = classe[0];\n    for (int i = 1; i < 3; i++) {\n        if (classe[i].note > meilleur.note) meilleur = classe[i];\n    }\n    printf(\"Meilleur : %s (%.1f)\\n\", meilleur.nom, meilleur.note);\n    return 0;\n}\n",
  },
  {
    id: "erreur-fuite",
    title: "Erreur : fuite mémoire",
    expectedError: "LEAK",
    code: `#include <stdlib.h>

int main() {
    int *p = malloc(sizeof(int));
    *p = 5;
    return 0;
}
`,
  },
  {
    id: "echange",
    title: "Pointeurs : échanger deux variables",
    code: `#include <stdio.h>

void echange(int *x, int *y) {
    int tmp = *x;
    *x = *y;
    *y = tmp;
}

int main() {
    int a = 1;
    int b = 2;
    echange(&a, &b);
    printf("a=%d b=%d\\n", a, b);
    return 0;
}
`,
  },
  {
    id: "erreur-null",
    title: "Erreur : pointeur NULL",
    expectedError: "NULL_DEREFERENCE",
    code: `int main() {
    int *p = NULL;
    *p = 5;
    return 0;
}
`,
  },
  {
    id: "bonjour",
    title: "Bonjour, monde",
    code: `#include <stdio.h>

int main() {
    printf("Bonjour, monde !\\n");
    return 0;
}
`,
  },
  {
    id: "somme",
    title: "Boucle for : somme de 1 à 5",
    code: `#include <stdio.h>

int main() {
    int somme = 0;
    for (int i = 1; i <= 5; i++) {
        somme += i;
    }
    printf("Somme = %d\\n", somme);
    return 0;
}
`,
  },
  {
    id: "fonction",
    title: "Une fonction et son appel",
    code: `#include <stdio.h>

int double_it(int n) {
    return n * 2;
}

int main() {
    int r = double_it(4);
    printf("%d\\n", r);
    return 0;
}
`,
  },
  {
    id: "factorielle",
    title: "Récursivité : factorielle",
    code: `#include <stdio.h>

int fact(int n) {
    if (n <= 1) {
        return 1;
    }
    return n * fact(n - 1);
}

int main() {
    printf("fact(4) = %d\\n", fact(4));
    return 0;
}
`,
  },
  {
    id: "passage-valeur",
    title: "Passage par valeur",
    code: `#include <stdio.h>

void tente(int x) {
    x = 99;
}

int main() {
    int a = 1;
    tente(a);
    printf("a vaut toujours %d\\n", a);
    return 0;
}
`,
  },
  {
    id: "erreur-division",
    title: "Erreur : division par zéro",
    expectedError: "DIVISION_BY_ZERO",
    code: `int main() {
    int a = 0;
    int b = 10 / a;
    return b;
}
`,
  },
  {
    id: "erreur-init",
    title: "Erreur : variable non initialisée",
    expectedError: "UNINITIALIZED_READ",
    code: `int main() {
    int x;
    int y = x + 1;
    return y;
}
`,
  },
  {
    id: "erreur-recursion",
    title: "Erreur : récursion sans fin",
    expectedError: "STACK_OVERFLOW",
    code: `int boucle(int n) {
    return boucle(n + 1);
}

int main() {
    return boucle(0);
}
`,
  },
  {
    id: "Double-free",
    title: "Erreur : double libération",
    expectedError: "DOUBLE_FREE",
    code: `#include <stdlib.h>

int main() {
    int *p = malloc(sizeof(int));
    free(p);
    free(p);
    return 0;
}
`,
  }
];